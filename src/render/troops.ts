// src/render/troops.ts
// Regiments on the field and in reserve, their markers and rank badges, and the firing and fall-back previews.
import type { GameState, Player, Position, SquarePreview, Unit } from '../types';
import { VETERAN_XP } from '../types';
import { troopFacing } from '../battle-animation';
import type { TroopPose } from '../battle-animation';
import { boardToScreen } from '../battlefield-view';
import { sortedReserve } from '../game-state';
import { isFast } from '../rules';
import { figureHp, isBrave, isElite, isGuard } from '../combat';
import { coordinate } from '../feedback';
import { drawRegiment, regimentBounds, regimentLayout, type RegimentFlair } from '../art';
import { monoFont, roundRect } from '../theme';
import type { RenderContext } from './context';
import { reserveUnitLayout } from './layout';

export const flairOf = (unit: Unit): RegimentFlair | undefined => isGuard(unit) ? 'guard' : isBrave(unit) ? 'native' : isElite(unit) ? 'elite' : undefined;

// --- Reserve Panel ---

export function renderReserve(rc: RenderContext, state: GameState, player: Player, y: number, selectedUnitIds: string[] = [], entering: ReadonlySet<string> = new Set(), after?: GameState, progress = 1): void {
  const { ctx } = rc;
  const top = y < rc.height / 2;
  const depth = rc.reserveHeight / (rc.cellSize * rc.groundScale);
  const near = top ? -depth : rc.rows;
  const far = near + depth;
  const corners = [[0, near], [rc.cols, near], [rc.cols, far], [0, far]]
    .map(([x, y]) => boardToScreen(rc, x!, y!));
  ctx.save(); ctx.beginPath();
  corners.forEach((p, i) => i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y));
  ctx.closePath(); ctx.clip();
  ctx.fillStyle = '#17271d30'; ctx.fill();
  ctx.strokeStyle = '#c4ba8270'; ctx.lineWidth = 1.5; ctx.stroke(); ctx.restore();
  const reserve = sortedReserve(state, player);
  const hidden = state.phase === 'deployment' && state.currentPlayer !== player;
  ctx.fillStyle = '#d2d0b4'; ctx.font = monoFont(9); ctx.textAlign = 'center'; ctx.textBaseline = 'top';
  ctx.fillText(hidden ? (rc.cellSize * rc.cols < 200 ? 'FORMATION HIDDEN' : 'OPPONENT FORMATION HIDDEN') : reserve.length ? 'RESERVE' : 'RESERVE · EMPTY', rc.width / 2, y + 3, rc.cellSize * rc.cols - 8);
  if (hidden) return;
  const remaining = after ? sortedReserve(after, player) : reserve;
  const destinations = reserveUnitLayout(rc, remaining.length, top);
  const t = Math.max(0, Math.min(1, progress)), travel = t * t * (3 - 2 * t);
  for (const slot of reserveUnitLayout(rc, reserve.length, top)) {
    const unit = reserve[slot.index]!;
    if (entering.has(unit.id)) continue;
    const destination = destinations[remaining.findIndex(u => u.id === unit.id)] ?? slot;
    const dx = destination.x - slot.x, dy = destination.y - slot.y;
    const moving = !!after && Math.hypot(dx, dy) > 0.5 && t > 0 && t < 1;
    const x = slot.x + dx * travel, cy = slot.y + dy * travel;
    const size = slot.size + (destination.size - slot.size) * travel;
    const forward = top ? 'south' : 'north';
    const facing = moving ? troopFacing(dx, dy, forward) : forward;
    drawRegiment(ctx, unit.type, player, x, cy, size, facing, unit.level, undefined,
      moving ? { kind: 'march', progress: t, volleyIndex: 0 } : undefined, undefined, flairOf(unit));
    drawRankBadge(ctx, unit, x, cy, size);
    // Horde wounds carry over between waves: a regiment short of figures says so, since resting it in reserve heals it.
    // The mark stays inside its own slot: "3/4" where there is room, a dot in a crowded tray.
    if (unit.maxLevel && unit.level < unit.maxLevel && !moving) {
      const bottom = boardToScreen(rc, (slot.left + slot.right) / 2, slot.lower).y;
      ctx.fillStyle = '#ffb38a';
      if (size >= 22) {
        ctx.font = monoFont(9, 'bold'); ctx.textAlign = 'center'; ctx.textBaseline = 'bottom';
        ctx.fillText(`${unit.level}/${unit.maxLevel}`, x, Math.min(cy + size * 0.4 + 9, bottom), size - 2);
      } else {
        ctx.beginPath(); ctx.arc(x, Math.min(cy + size * 0.4, bottom - 3), 2.5, 0, Math.PI * 2); ctx.fill();
      }
    }
    if (selectedUnitIds.includes(unit.id)) {
      const bounds = regimentBounds(unit.type, player, size, facing, unit.level);
      ctx.strokeStyle = '#78f3ff'; ctx.lineWidth = 2;
      ctx.strokeRect(x + bounds.left - 3, cy + bounds.top - 3,
        bounds.right - bounds.left + 6, bounds.bottom - bounds.top + 6);
    }
  }
}

// --- Unit rendering in grid ---

export function renderTroops(rc: RenderContext, poses: TroopPose[], gridTop: number, selectedUnitIds: string[], flipped: boolean, preview?: SquarePreview, frontId?: string, candidates: string[] = []): void {
  const { ctx, cellSize, gridOffsetX } = rc;
  for (const pose of [...poses].sort((a, b) => a.y - b.y)) {
    const unit = pose.unit;
    const { x: cx, y: cy } = boardToScreen(rc, pose.x, pose.y);
    const size = pose.size * cellSize * rc.unitScale;
    const selected = selectedUnitIds.includes(unit.id);
    const spent = !unit.advance && (unit.hasAttacked || (unit.hasMoved && (!isFast(unit) || unit.movedSquares !== 1)));
    ctx.save();
    ctx.globalAlpha = pose.opacity;
    if (selected) {
      ctx.strokeStyle = '#78f3ff'; ctx.lineWidth = 3;
      const bounds = regimentBounds(unit.type, unit.owner, size, pose.facing, unit.level, unit.square);
      const left = Math.round(cx) + bounds.left - 3, top = Math.round(cy) + bounds.top - 3;
      const width = bounds.right - bounds.left + 6, height = bounds.bottom - bounds.top + 6;
      const corner = Math.min(7, width / 3, height / 3);
      for (const [dx, dy, sx, sy] of [[0, 0, 1, 1], [width, 0, -1, 1], [0, height, 1, -1], [width, height, -1, -1]]) {
        ctx.beginPath(); ctx.moveTo(left + dx!, top + dy! + sy! * corner); ctx.lineTo(left + dx!, top + dy!); ctx.lineTo(left + dx! + sx! * corner, top + dy!); ctx.stroke();
      }
      // A solid pointer is readable even over pale terrain and in crowded squares.
      const center = left + width / 2;
      ctx.beginPath(); ctx.moveTo(center - 5, top - 8);
      ctx.lineTo(center + 5, top - 8); ctx.lineTo(center, top - 1); ctx.closePath();
      ctx.strokeStyle = '#07131d'; ctx.lineWidth = 3; ctx.stroke();
      ctx.fillStyle = '#78f3ff'; ctx.fill();
    }
    const candidate = !selected && candidates.includes(unit.id);
    if (candidate) {
      // Regiments able to join the planned assault get a dashed marker; tapping adds them.
      const bounds = regimentBounds(unit.type, unit.owner, size, pose.facing, unit.level, unit.square);
      ctx.strokeStyle = '#ffd36e'; ctx.lineWidth = 2; ctx.setLineDash([4, 3]);
      roundRect(ctx, Math.round(cx) + bounds.left - 3, Math.round(cy) + bounds.top - 3, bounds.right - bounds.left + 6, bounds.bottom - bounds.top + 6, 5);
      ctx.stroke(); ctx.setLineDash([]);
    }
    ctx.globalAlpha = pose.opacity * (selected || candidate ? 1 : spent ? 0.65 : selectedUnitIds.length || candidates.length ? 0.75 : 1);
    const outcome = preview?.unitDamage?.find(d => d.unitId === unit.id);
    drawRegiment(ctx, unit.type, unit.owner, cx, cy, size, pose.facing, unit.level, pose.casualties, pose.motion,
      outcome ? { remaining: unit.level - outcome.damage, wounds: outcome.wounds, hp: outcome.figureHp } : undefined, flairOf(unit), unit.square);
    if (preview && selected) {
      const pool = preview.pools?.find(p => p.unitId === unit.id);
      const label = pool ? `${pool.shots}×${pool.power}` : 'NO SHOT';
      ctx.font = monoFont(Math.max(7, Math.min(10, cellSize / 15)), 'bold');
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      const w = ctx.measureText(label).width + 6;
      const ly = cy - size * 0.52 - 10;
      ctx.fillStyle = pool ? '#342c18ee' : '#202924ee'; ctx.fillRect(cx - w / 2, ly - 6, w, 12);
      ctx.fillStyle = pool ? '#ffe1a0' : '#a5afa7'; ctx.fillText(label, cx, ly);
    }
    if (unit.id === frontId) {
      ctx.fillStyle = '#17241deb'; ctx.strokeStyle = '#f8d58b'; ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.arc(cx - size * 0.38, cy - size * 0.32, 9, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      ctx.fillStyle = '#ffe6ac'; ctx.font = monoFont(10, 'bold'); ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText('1', cx - size * 0.38, cy - size * 0.32);
    }
    ctx.globalAlpha = pose.opacity;
    const hpY = Math.min(gridTop + cellSize * rc.rows * rc.groundScale - 7, cy + size * 0.43);
    drawRankBadge(ctx, unit, cx, cy, size);
    if (unit.level > 0 && unit.wounds) {
      ctx.font = monoFont(8, 'bold'); ctx.textAlign = 'center'; ctx.textBaseline = 'top';
      ctx.fillStyle = '#251e17'; ctx.fillRect(cx - 16, hpY - 1, 32, 11);
      ctx.fillStyle = '#ffd597'; ctx.fillText(`${figureHp(unit) - unit.wounds}/${figureHp(unit)}`, cx, hpY);
    }
    if (spent) {
      ctx.font = monoFont(9, 'bold'); ctx.fillStyle = '#f9e8bc'; ctx.textAlign = 'center';
      ctx.fillText('✓', cx + size * 0.35, hpY + 5);
    }
    if (unit.advance) {
      ctx.font = monoFont(10, 'bold'); ctx.fillStyle = '#ffd36e'; ctx.textAlign = 'center';
      ctx.fillText('➜', cx + size * 0.35, hpY + 5);
    }
    if (unit.shaken) {
      // Broken regiments carry a small red pennant until their army's turn has passed.
      const px = cx - size * 0.38, py = hpY + 5;
      ctx.fillStyle = '#2a1512ee'; ctx.strokeStyle = '#e07a5f'; ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.arc(px, py, 7, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      ctx.fillStyle = '#ffb8a0'; ctx.font = monoFont(10, 'bold'); ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText('!', px, py + 0.5);
    }
    ctx.restore();
  }
}

/** Veterans earn a star, Elites two, and the Guard a crown — on the field and in reserve alike. */
function drawRankBadge(ctx: CanvasRenderingContext2D, unit: Unit, cx: number, cy: number, size: number): void {
  if ((unit.experience ?? 0) < VETERAN_XP) return;
  const guard = isGuard(unit);
  ctx.font = monoFont(guard ? 12 : 9, 'bold'); ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = guard ? '#ffd36e' : '#ffe1a0'; ctx.strokeStyle = guard ? '#4a1414' : '#18231e'; ctx.lineWidth = 3;
  const rank = guard ? '♛' : isElite(unit) ? '★★' : '★';
  ctx.strokeText(rank, cx + size * 0.36, cy - size * 0.3);
  ctx.fillText(rank, cx + size * 0.36, cy - size * 0.3);
}

/** Each line begins at a participating regiment, never at an entire selected tile. */
export function renderFiringPreview(rc: RenderContext, poses: TroopPose[], preview: SquarePreview, target: Position, flipped: boolean): void {
  const { ctx, cellSize } = rc;
  const to = boardToScreen(rc, (flipped ? rc.cols - 1 - target.col : target.col) + 0.5, (flipped ? target.row : rc.rows - 1 - target.row) + 0.5);
  ctx.save();
  for (const pool of preview.pools ?? []) {
    const pose = poses.find(p => p.unit.id === pool.unitId);
    if (!pose) continue;
    const from = boardToScreen(rc, pose.x, pose.y);
    const dx = to.x - from.x, dy = to.y - from.y, length = Math.hypot(dx, dy);
    if (!length) continue;
    const start = cellSize * 0.15, end = Math.min(cellSize * 0.24, length * 0.35);
    const tx = to.x - dx / length * end, ty = to.y - dy / length * end;
    ctx.strokeStyle = pool.type === 'artillery' ? '#f4c76e' : pool.type === 'cavalry' ? '#d0e9ff' : '#fff0be';
    ctx.fillStyle = ctx.strokeStyle; ctx.lineWidth = pool.type === 'artillery' ? 2.5 : 1.5;
    ctx.setLineDash(pool.type === 'cavalry' ? [] : [4, 5]); ctx.beginPath();
    ctx.moveTo(from.x + dx / length * start, from.y + dy / length * start); ctx.lineTo(tx, ty); ctx.stroke();
    ctx.setLineDash([]); ctx.save(); ctx.translate(tx, ty); ctx.rotate(Math.atan2(dy, dx));
    ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(-7, -3); ctx.lineTo(-7, 3); ctx.closePath(); ctx.fill(); ctx.restore();
  }
  ctx.restore();
}

/** The resolver supplies destinations, including blocked/full rear squares. */
export function renderRetreatPreview(rc: RenderContext, poses: TroopPose[], preview: SquarePreview, flipped: boolean): void {
  const { ctx, cellSize } = rc;
  ctx.save();
  const labeled = new Set<string>();
  for (const retreat of preview.retreatMoves ?? []) {
    const pose = poses.find(p => p.unit.id === retreat.unitId);
    if (!pose) continue;
    const from = boardToScreen(rc, pose.x, pose.y);
    const ghost = preview.retreatGhosts?.find(g => g.unit.id === retreat.unitId);
    const slot = ghost ? regimentLayout(ghost.formationSize)[ghost.slotIndex]! : { x: 0.5, y: 0.52, size: 0.46 };
    const to = boardToScreen(rc, (flipped ? rc.cols - 1 - retreat.to.col : retreat.to.col) + slot.x,
      (flipped ? retreat.to.row : rc.rows - 1 - retreat.to.row) + slot.y);
    ctx.strokeStyle = '#b1eddf'; ctx.fillStyle = '#b1eddf'; ctx.lineWidth = 2; ctx.setLineDash([4, 4]);
    ctx.beginPath(); ctx.moveTo(from.x, from.y); ctx.lineTo(to.x, to.y); ctx.stroke(); ctx.setLineDash([]);
    ctx.save(); ctx.translate(to.x, to.y); ctx.rotate(Math.atan2(to.y - from.y, to.x - from.x));
    ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(-9, -5); ctx.lineTo(-9, 5); ctx.closePath(); ctx.fill(); ctx.restore();
    if (ghost) {
      ctx.save(); ctx.globalAlpha = 0.4;
      drawRegiment(ctx, ghost.unit.type, ghost.unit.owner, to.x, to.y, slot.size * cellSize * rc.unitScale, pose.facing, ghost.unit.level, undefined, undefined, undefined, flairOf(ghost.unit));
      ctx.restore();
    }
    ctx.font = monoFont(Math.max(8, Math.min(11, cellSize / 12)), 'bold'); ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    const destination = coordinate(retreat.to);
    if (labeled.has(destination)) continue;
    labeled.add(destination);
    const label = boardToScreen(rc, (flipped ? rc.cols - 1 - retreat.to.col : retreat.to.col) + 0.5, (flipped ? retreat.to.row : rc.rows - 1 - retreat.to.row) + 0.9);
    const text = `FALL BACK ${destination}`, w = ctx.measureText(text).width + 10;
    ctx.fillStyle = '#142b27ed'; ctx.fillRect(label.x - w / 2, label.y - 8, w, 15);
    ctx.fillStyle = '#cbfff1'; ctx.fillText(text, label.x, label.y);
  }
  // Open Field: a charge drives the front regiment that holds one tile on.
  const shove = preview.shove, pose = shove?.to && poses.find(p => p.unit.id === shove.unitId);
  if (shove?.to && pose) {
    const from = boardToScreen(rc, pose.x, pose.y);
    const to = boardToScreen(rc, (flipped ? rc.cols - 1 - shove.to.col : shove.to.col) + 0.5, (flipped ? shove.to.row : rc.rows - 1 - shove.to.row) + 0.52);
    ctx.strokeStyle = ctx.fillStyle = '#ffd59a'; ctx.lineWidth = 2.5; ctx.setLineDash([6, 4]);
    ctx.beginPath(); ctx.moveTo(from.x, from.y); ctx.lineTo(to.x, to.y); ctx.stroke(); ctx.setLineDash([]);
    ctx.save(); ctx.translate(to.x, to.y); ctx.rotate(Math.atan2(to.y - from.y, to.x - from.x));
    ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(-10, -6); ctx.lineTo(-10, 6); ctx.closePath(); ctx.fill(); ctx.restore();
    const label = boardToScreen(rc, (flipped ? rc.cols - 1 - shove.to.col : shove.to.col) + 0.5, (flipped ? shove.to.row : rc.rows - 1 - shove.to.row) + 0.9);
    ctx.font = monoFont(Math.max(8, Math.min(11, cellSize / 12)), 'bold'); ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    const text = `SHOVED ${coordinate(shove.to)}`, w = ctx.measureText(text).width + 10;
    ctx.fillStyle = '#3d2c14ed'; ctx.fillRect(label.x - w / 2, label.y - 8, w, 15);
    ctx.fillStyle = '#ffe9c4'; ctx.fillText(text, label.x, label.y);
  }
  ctx.restore();
}
