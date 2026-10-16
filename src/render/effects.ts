// src/render/effects.ts
// Battle effects while an attack resolves: muzzle flashes, powder smoke, shot, impacts and damage labels.
import { troopPoses, returnFireShooters, IMPACT_TIME, RETURN_IMPACT } from '../battle-animation';
import type { BattleAnimation, TroopPose } from '../battle-animation';
import { boardToScreen } from '../battlefield-view';
import { figureSlot, figureFacing, volleyTime, returnVolleyTime, MUSKET_FLIGHT } from '../art';
import { monoFont } from '../theme';
import type { RenderContext } from './context';

// These soft particles only change position, scale and opacity during a battle.
// Rasterize their gradients once rather than rebuilding every puff on every frame.
const particleSprites = new Map<string, HTMLCanvasElement>();
function drawSoftParticle(ctx: CanvasRenderingContext2D, kind: 'smoke' | 'dust' | 'flash', x: number, y: number, radius: number): void {
  let sprite = particleSprites.get(kind);
  if (!sprite) {
    sprite = document.createElement('canvas'); sprite.width = sprite.height = 96;
    const paint = sprite.getContext('2d')!;
    const gradient = paint.createRadialGradient(48, 48, 0, 48, 48, 48);
    const stops = kind === 'smoke' ? ['#f1ede1ee', '#d6d5c9b0', '#c2c9ba00']
      : kind === 'dust' ? ['#b7a57a90', '#aa99776a', '#9b906e00'] : ['#ffedb2', '#e6b16aac', '#dca35a00'];
    gradient.addColorStop(0, stops[0]!);
    gradient.addColorStop(kind === 'flash' ? 0.35 : kind === 'dust' ? 0.55 : 0.5, stops[1]!);
    gradient.addColorStop(1, stops[2]!);
    paint.fillStyle = gradient; paint.fillRect(0, 0, 96, 96);
    particleSprites.set(kind, sprite);
  }
  ctx.drawImage(sprite, x - radius, y - radius, radius * 2, radius * 2);
}

/** Black-powder smoke expands quickly, then drifts and thins through the reload. */
function renderPowderSmoke(ctx: CanvasRenderingContext2D, x: number, y: number, age: number, scale: number, cannon: boolean): void {
  if (age < 0 || age >= 1) return;
  ctx.save();
  const spread = Math.sqrt(age);
  ctx.globalAlpha = 0.65 * Math.min(1, age / 0.035) * Math.pow(1 - age, 1.3);
  for (let puff = 0; puff < (cannon ? 7 : 5); puff++) {
    const radius = ((cannon ? 5 : 3) + spread * (cannon ? 15 : 10)) * scale;
    const sx = x + (spread * ((puff * 17) % 23 - 8) + age * 12) * scale;
    const sy = y - (spread * 12 + age * 14 + ((puff * 11) % 9 - 4) * spread) * scale;
    drawSoftParticle(ctx, 'smoke', sx, sy, radius);
  }
  ctx.restore();
}

/** Round shot strikes the ground with a brief flash, kicked-up dirt and lingering dust. */
function renderCannonImpact(ctx: CanvasRenderingContext2D, x: number, y: number, age: number, scale: number): void {
  if (age < 0 || age >= 1) return;
  ctx.save();
  ctx.globalAlpha = (1 - age) * 0.8;
  ctx.fillStyle = '#3e3327';
  ctx.beginPath(); ctx.ellipse(x, y + 2 * scale, (4 + age * 5) * scale, 2 * scale, 0, 0, Math.PI * 2); ctx.fill();
  if (age < 0.18) {
    const radius = (5 + age * 35) * scale;
    drawSoftParticle(ctx, 'flash', x, y, radius);
  }
  for (let grain = 0; grain < 9; grain++) {
    const angle = grain * 2.4;
    const spread = Math.min(1, age * 2.5);
    const dx = Math.cos(angle) * (10 + grain * 1.7) * spread * scale;
    const dy = Math.sin(angle) * 8 * spread * scale - Math.sin(spread * Math.PI) * (9 + grain) * scale;
    ctx.fillStyle = grain % 2 ? '#70603e' : '#b5a17c';
    ctx.fillRect(x + dx, y + dy, 2 * scale, 2 * scale);
  }
  for (let puff = 0; puff < 4; puff++) {
    const radius = (5 + Math.sqrt(age) * 17) * scale;
    const sx = x + (puff - 1.5) * age * 14 * scale, sy = y - age * (12 + puff * 3) * scale;
    drawSoftParticle(ctx, 'dust', sx, sy, radius);
  }
  ctx.restore();
}

/** Where one figure's muzzle is, on screen, for a regiment drawn at `center`. */
function muzzleOf(rc: RenderContext, pose: TroopPose, center: { x: number; y: number }, figure: number) {
  const { cellSize } = rc;
  const slot = figureSlot(figure, pose.unit.square), facing = figureFacing(figure, pose.facing, pose.unit.square);
  const facesRight = facing === 'east', vertical = facing === 'north' || facing === 'south';
  const x = center.x + slot[0] * pose.size * cellSize * rc.unitScale;
  const y = center.y + slot[1] * pose.size * cellSize * rc.unitScale;
  const muzzleScale = pose.size * cellSize * rc.unitScale * 0.55;
  const north = facing === 'north', gun = pose.unit.type === 'artillery';
  return { x, y,
    muzzleX: x + muzzleScale * (vertical ? (gun ? -0.075 : north ? -0.1 : 0) : (facesRight ? 0.34 : -0.34)),
    muzzleY: y + muzzleScale * (vertical ? (gun ? north ? -0.18 : 0.055 : north ? -0.4 : -0.19) : gun ? -0.1 : -0.18) };
}

interface Shot { muzzleX: number; muzzleY: number; smokeX: number; smokeY: number; landX: number; landY: number;
  aimX: number; aimY: number; shotAt: number; arrival: number; cannon: boolean }
/** One figure's shot: muzzle flash, powder smoke, the ball in flight and where it lands. */
function renderShot(rc: RenderContext, shot: Shot, t: number, effectScale: number): void {
  const { ctx, cellSize } = rc;
  const { muzzleX, muzzleY, landX, landY, shotAt, arrival, cannon } = shot;
  const dx = shot.aimX - muzzleX, dy = shot.aimY - muzzleY, length = Math.hypot(dx, dy) || 1;
  if (t >= shotAt && t < shotAt + 0.035) {
    const fade = 1 - (t - shotAt) / 0.035;
    ctx.save(); ctx.globalAlpha *= fade;
    drawSoftParticle(ctx, 'flash', muzzleX, muzzleY, (cannon ? 17 : 9) * effectScale);
    ctx.translate(muzzleX, muzzleY); ctx.rotate(Math.atan2(dy, dx));
    ctx.fillStyle = '#fff1b1'; ctx.beginPath();
    ctx.moveTo(-2, -2 * effectScale); ctx.lineTo((cannon ? 16 : 9) * effectScale, 0);
    ctx.lineTo(-2, 2 * effectScale); ctx.closePath(); ctx.fill(); ctx.restore();
  }
  renderPowderSmoke(ctx, shot.smokeX, shot.smokeY, (t - shotAt) / (0.98 - shotAt), effectScale, cannon);
  if (cannon) renderCannonImpact(ctx, landX, landY, (t - arrival) / (1 - arrival), effectScale);
  const firing = (t - shotAt) / (arrival - shotAt);
  if (!cannon && firing > 1 && firing < 1.7) {
    ctx.save(); ctx.globalAlpha = (1.7 - firing) / 0.7;
    ctx.fillStyle = '#d6c9a0';
    ctx.beginPath(); ctx.arc(landX, landY, (2 + (firing - 1) * 5) * effectScale, 0, Math.PI * 2); ctx.fill();
    ctx.restore();
  }
  if (firing >= 0 && firing <= 1) {
    const px = muzzleX + (landX - muzzleX) * firing;
    const py = muzzleY + (landY - muzzleY) * firing - (cannon ? Math.sin(firing * Math.PI) * cellSize * 0.16 : 0);
    if (cannon) {
      ctx.fillStyle = '#20231f'; ctx.beginPath(); ctx.arc(px, py, 2.5 * effectScale, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#777967'; ctx.beginPath(); ctx.arc(px - effectScale, py - effectScale, effectScale, 0, Math.PI * 2); ctx.fill();
    } else {
      ctx.strokeStyle = '#fff3b9'; ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.moveTo(px, py); ctx.lineTo(px - dx / length * 12, py - dy / length * 12); ctx.stroke();
    }
  }
}

/** Gunfire comes from participating regiments, never every unit in the source square. */
export function renderBattleEffects(rc: RenderContext, animation: BattleAnimation, t: number, gridTop: number, flipped: boolean, poses: TroopPose[]): void {
  const { ctx, cellSize, gridOffsetX } = rc;
  const result = animation.attack!;
  const before = troopPoses(animation.before, flipped);
  const moving = new Map(poses.map(p => [p.unit.id, p]));
  const target = boardToScreen(rc, (flipped ? 2 - result.targetSquare.col : result.targetSquare.col) + 0.5,
    (flipped ? result.targetSquare.row : 3 - result.targetSquare.row) + 0.58);
  const tx = target.x, ty = target.y;
  const effectScale = Math.max(0.8, Math.min(1.6, cellSize / 140));
  ctx.save();
  for (const [index, id] of result.attackerIds.entries()) {
    const pose = moving.get(id) ?? before.get(id);
    if (!pose) continue;
    const center = boardToScreen(rc, pose.x, pose.y);
    const start = before.get(id) ?? pose;
    const origin = boardToScreen(rc, start.x, start.y);
    for (let figure = 0; figure < pose.unit.level; figure++) {
      const { x, y, muzzleX, muzzleY } = muzzleOf(rc, pose, center, figure);
      const shotAt = volleyTime(index, figure, pose.unit.type);
      if (pose.unit.type === 'cavalry') {
        if (t > 0.25 && t < 0.55) {
          ctx.strokeStyle = '#fff2bc'; ctx.lineWidth = 2;
          ctx.beginPath(); ctx.moveTo(x - 5, y - 12); ctx.lineTo(x + 7, y + 2); ctx.stroke();
        }
        continue;
      }
      const cannon = pose.unit.type === 'artillery';
      // Each ball has its own fixed landing point, shared by its trajectory and impact.
      // Musket balls cross the field in about 100 ms at normal playback speed.
      renderShot(rc, { muzzleX, muzzleY, smokeX: muzzleX + origin.x - center.x, smokeY: muzzleY + origin.y - center.y,
        landX: tx + (cannon ? ((figure + index) % 5 - 2) * cellSize * 0.035 : 0), landY: ty + (cannon ? (figure % 3 - 1) * cellSize * 0.035 : 0),
        aimX: tx, aimY: ty, shotAt, arrival: pose.unit.type === 'infantry' ? shotAt + MUSKET_FLIGHT : IMPACT_TIME, cannon }, t, effectScale);
    }
  }
  // Return fire: the defenders that held fire back at the attacking tile, each ball landing among the regiments it hits.
  const victims = (result.returnFire ?? []).map(d => moving.get(d.unitId) ?? before.get(d.unitId)).filter(p => !!p);
  if (victims.length) for (const [index, shooter] of returnFireShooters(animation).entries()) {
    const pose = moving.get(shooter.id);
    if (!pose) continue;
    const center = boardToScreen(rc, pose.x, pose.y);
    for (let figure = 0; figure < pose.unit.level; figure++) {
      const shotAt = returnVolleyTime(index, figure);
      if (t < shotAt || t > 1) continue;
      const { muzzleX, muzzleY } = muzzleOf(rc, pose, center, figure);
      const victim = victims[(figure + index) % victims.length]!;
      const aim = boardToScreen(rc, victim.x, victim.y);
      const spread = victim.size * cellSize * rc.unitScale * 0.18;
      renderShot(rc, { muzzleX, muzzleY, smokeX: muzzleX, smokeY: muzzleY, aimX: aim.x, aimY: aim.y,
        landX: aim.x + ((figure * 7 + index * 3) % 5 - 2) * spread * 0.5, landY: aim.y + ((figure * 5 + index) % 3 - 1) * spread * 0.4,
        shotAt, arrival: shotAt + MUSKET_FLIGHT, cannon: false }, t, effectScale);
    }
  }
  if (t >= IMPACT_TIME) {
    const impact = (t - IMPACT_TIME) / (1 - IMPACT_TIME);
    for (const damage of result.unitDamage) {
      const pose = moving.get(damage.unitId) ?? before.get(damage.unitId)!;
      const { x, y } = boardToScreen(rc, pose.x, pose.y);
      if (impact < 0.35) {
        for (let i = 0; i < 8; i++) {
          const angle = i * Math.PI / 4;
          ctx.fillStyle = result.hasArtillery ? (i % 2 ? '#9d835f' : '#c5b087') : '#d6c9a0';
          ctx.fillRect(x + Math.cos(angle) * impact * 65, y + Math.sin(angle) * impact * 65, 3, 3);
        }
      }
      ctx.save(); ctx.globalAlpha *= Math.min(1, impact / 0.06, (1 - impact) / 0.18);
      ctx.font = monoFont(12, 'bold'); ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      const oldPose = before.get(damage.unitId)!;
      const retreated = !damage.destroyed && (Math.abs(pose.y - oldPose.y) > 0.35);
      const text = damage.destroyed ? `DESTROYED` : retreated ? `−${damage.damage} FALL BACK` : damage.damage ? `−${damage.damage} FIGURE${damage.damage === 1 ? '' : 'S'}` : `−${damage.healthDamage} HP`;
      const labelY = y - pose.size * cellSize * rc.unitScale * 0.4 - impact * 10;
      const w = ctx.measureText(text).width + 8;
      ctx.fillStyle = '#231c17e8'; ctx.fillRect(x - w / 2, labelY - 9, w, 18);
      ctx.fillStyle = damage.destroyed ? '#ffb9a0' : '#fff0c1'; ctx.fillText(text, x, labelY);
      ctx.restore();
    }
    // The order a cleared tile earns follows the main impact; return fire is named as its volley lands.
    const late = (impact - 0.12) / 0.88, answered = (t - RETURN_IMPACT) / (1 - RETURN_IMPACT);
    const label = (text: string, x: number, y: number, color: string, age: number) => {
      ctx.save(); ctx.globalAlpha *= Math.max(0, Math.min(1, age / 0.06, (1 - age) / 0.18));
      ctx.font = monoFont(12, 'bold'); ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      const w = ctx.measureText(text).width + 8;
      ctx.fillStyle = '#231c17e8'; ctx.fillRect(x - w / 2, y - 9, w, 18);
      ctx.fillStyle = color; ctx.fillText(text, x, y);
      ctx.restore();
    };
    if (answered > 0) for (const damage of result.returnFire ?? []) {
      const pose = moving.get(damage.unitId) ?? before.get(damage.unitId);
      if (!pose) continue;
      const { x, y } = boardToScreen(rc, pose.x, pose.y);
      if (answered < 0.3) for (let i = 0; i < 6; i++) {
        const angle = i * Math.PI / 3 + 0.4;
        ctx.fillStyle = '#d6c9a0';
        ctx.fillRect(x + Math.cos(angle) * answered * 70, y + Math.sin(angle) * answered * 70, 3, 3);
      }
      label(damage.destroyed ? 'RETURN FIRE · DESTROYED' : damage.damage ? `RETURN FIRE −${damage.damage}` : `RETURN FIRE −${damage.healthDamage} HP`,
        x, y - pose.size * cellSize * rc.unitScale * 0.4 - answered * 10, '#ffb9a0', answered);
    }
    if (late > 0 && result.momentum) label('+1 ORDER', tx, ty + cellSize * 0.28 - late * 10, '#b9eba2', late);
  }
  ctx.restore();
}
