import type { UnitType, Player } from './types';

let field: HTMLCanvasElement | null = null;
const sprites = new Map<string, HTMLCanvasElement>();
const shadows = new Map<string, HTMLCanvasElement>();
const types: UnitType[] = ['infantry', 'cavalry', 'artillery'];
// Packed regions in the 1086×1448 marching atlas: blue/red stride, then blue/red passing.
// Explicit bounds keep long barrels inside their sprite and preserve aspect ratio.
const MARCH_REGIONS = [
  [[59, 29, 197, 336], [337, 50, 332, 325], [678, 105, 394, 267]],
  [[63, 384, 184, 331], [338, 403, 330, 322], [679, 458, 394, 266]],
  [[81, 751, 152, 323], [334, 752, 329, 323], [678, 807, 388, 273]],
  [[85, 1098, 153, 316], [334, 1099, 329, 321], [680, 1154, 390, 265]],
] as const;
export const FIGURE_SLOTS = [[0, 0.02], [-0.2, -0.15], [0.2, 0.19], [-0.2, 0.25], [0.2, -0.22]] as const;
export const volleyTime = (regiment: number, figure: number) => 0.18 + (regiment % 3) * 0.025 + figure * 0.015;
export interface FigureMotion { kind: 'march' | 'attack'; progress: number; volleyIndex: number }

/** Shared frame selection keeps each moving figure and its cast shadow in step. */
export function figureFrame(type: UnitType, motion: FigureMotion | undefined, figure: number): number {
  if (!motion || motion.progress <= 0 || motion.progress >= 1) return 0;
  const t = motion.progress;
  if (motion.kind === 'march') return 2 + Math.floor(t * 4 + figure * 0.5) % 2;
  if (type === 'cavalry') return t > 0.18 && t < 0.62 ? Math.floor(t * 12 + figure * 0.5) % 2 : 0;
  return t - volleyTime(motion.volleyIndex, figure) > 0.1 && t < 0.94 ? 1 : 0;
}

function load(image: HTMLImageElement, path: string): Promise<void> {
  return new Promise((resolve, reject) => {
    image.onload = () => resolve();
    image.onerror = () => reject(new Error(`Cannot load artwork: ${path}`));
    image.src = `${(import.meta as ImportMeta & { env: { BASE_URL: string } }).env.BASE_URL}art/${path}`;
  });
}

export async function loadArt(): Promise<void> {
  const terrain = new Image();
  const atlas = new Image();
  const motion = new Image();
  const march = new Image();
  const results = await Promise.allSettled([
    load(terrain, 'battlefield-painted-v1.png'),
    load(atlas, 'troops-painted-v1.png'),
    load(motion, 'troops-painted-motion-v1.png'),
    load(march, 'troops-painted-march-v1.png'),
  ]);
  if (results[0]!.status === 'fulfilled') {
    field = document.createElement('canvas');
    field.width = terrain.width; field.height = terrain.height;
    const ctx = field.getContext('2d')!;
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(terrain, 0, 0, field.width, field.height);
  }
  for (const [frame, source] of [atlas, motion, march, march].entries()) {
    if (results[Math.min(frame + 1, 3)]!.status === 'fulfilled') {
      for (const owner of [1, 2] as const) {
        types.forEach((type, column) => {
          const sprite = document.createElement('canvas');
          sprite.width = 256;
          sprite.height = 256;
          const ctx = sprite.getContext('2d')!;
          ctx.imageSmoothingEnabled = true;
          ctx.imageSmoothingQuality = 'high';
          if (frame >= 2) {
            const [sx, sy, width, height] = MARCH_REGIONS[(frame - 2) * 2 + owner - 1]![column]!;
            const scale = 0.64; // Match body heights to the 256px idle/combat sprites.
            const baseline = type === 'cavalry' ? 246 : 230;
            ctx.drawImage(source, sx, sy, width, height, (256 - width * scale) / 2, baseline - height * scale, width * scale, height * scale);
          } else {
            ctx.drawImage(source, column * source.width / 3, (owner - 1) * source.height / 2,
              source.width / 3, source.height / 2, 0, 0, 256, 256);
          }
          sprites.set(`${owner}-${type}-${frame}`, sprite);
          // Use the actual sprite alpha, so boots, wheels and horses cast distinct shadows.
          const shadow = document.createElement('canvas'); shadow.width = sprite.width; shadow.height = sprite.height;
          const shadowCtx = shadow.getContext('2d')!;
          shadowCtx.drawImage(sprite, 0, 0); shadowCtx.globalCompositeOperation = 'source-in';
          shadowCtx.fillStyle = '#172018'; shadowCtx.fillRect(0, 0, shadow.width, shadow.height);
          shadows.set(`${owner}-${type}-${frame}`, shadow);
        });
      }
    }
  }
  for (const result of results) {
    if (result.status === 'rejected') console.warn(result.reason);
  }
}

export function drawTerrain(ctx: CanvasRenderingContext2D, x: number, y: number, width: number, height: number): void {
  ctx.save();
  ctx.imageSmoothingEnabled = true;
  if (field) ctx.drawImage(field, x, y, width, height);
  else { ctx.fillStyle = '#79764b'; ctx.fillRect(x, y, width, height); }
  ctx.restore();
}

export function drawRegiment(ctx: CanvasRenderingContext2D, type: UnitType, owner: Player, cx: number, cy: number, size: number, facingRight = false, strength = 3, casualties?: { count: number; progress: number }, motion?: FigureMotion, forecast?: { remaining: number; wounds: number }): void {
  ctx.save();
  ctx.imageSmoothingEnabled = true;
  ctx.translate(Math.round(cx), Math.round(cy));
  if (facingRight) ctx.scale(-1, 1);
  // Fixed slots keep survivors in place when their neighbours fall.
  const figureSize = Math.round(size * 0.55);
  // Cast all shadows first, onto the ground, not across the next figure's body.
  for (let i = 0; i < strength; i++) {
    const shadow = shadows.get(`${owner}-${type}-${figureFrame(type, motion, i)}`) ?? shadows.get(`${owner}-${type}-0`);
    if (!shadow) continue;
    const [x, y] = FIGURE_SLOTS[i]!;
    ctx.save();
    ctx.translate(x * size, y * size + figureSize * 0.41);
    // Sunlight always comes from the upper left, even when the sprites face right.
    ctx.transform(1, 0, facingRight ? 0.62 : -0.62, 0.26, 0, 0);
    ctx.globalAlpha *= 0.3;
    ctx.filter = 'blur(0.7px)';
    ctx.drawImage(shadow, -figureSize / 2, -figureSize * 0.91, figureSize, figureSize);
    ctx.restore();
  }
  for (const i of [4, 1, 0, 2, 3]) {
    const fallen = i >= strength;
    if (fallen && (!casualties || i >= strength + casualties.count || casualties.progress >= 1)) continue;
    const [x, y] = FIGURE_SLOTS[i]!;
    const frame = fallen ? 0 : figureFrame(type, motion, i);
    ctx.save();
    ctx.translate(Math.round(x! * size), Math.round(y! * size));
    if (motion && !fallen) {
      const t = motion.progress;
      if (motion.kind === 'march') {
        const stride = Math.sin(t * Math.PI * 4 + i * Math.PI * 0.5);
        const lift = type === 'artillery' ? 0.006 : type === 'cavalry' ? 0.025 : 0.018;
        ctx.translate(0, -Math.abs(stride) * size * lift);
      } else if (type === 'cavalry') {
        if (t > 0.18 && t < 0.62) ctx.translate(0, -Math.abs(Math.sin(t * Math.PI * 12 + i)) * size * 0.035);
      } else {
        const sinceShot = t - volleyTime(motion.volleyIndex, i);
        if (sinceShot >= 0 && sinceShot < 0.1) ctx.translate(Math.sin(sinceShot / 0.1 * Math.PI) * size * (type === 'artillery' ? 0.08 : 0.04), 0);
      }
    }
    if (fallen) {
      ctx.globalAlpha *= 1 - casualties!.progress;
      ctx.translate(0, casualties!.progress * size * 0.2);
      ctx.rotate(casualties!.progress * 0.9);
    }
    const sprite = sprites.get(`${owner}-${type}-${frame}`) ?? sprites.get(`${owner}-${type}-0`);
    if (forecast && i >= forecast.remaining) ctx.globalAlpha *= 0.5;
    if (sprite) ctx.drawImage(sprite, -Math.round(figureSize / 2), -Math.round(figureSize / 2), figureSize, figureSize);
    else {
      ctx.fillStyle = owner === 1 ? '#72bce5' : '#ed826a';
      ctx.fillRect(-figureSize / 4, -figureSize / 4, figureSize / 2, figureSize / 2);
    }
    if (forecast && !fallen) {
      ctx.globalAlpha = 1;
      const doomed = i >= forecast.remaining;
      const wounded = i === forecast.remaining - 1 && forecast.wounds > 0;
      if (doomed || wounded) {
        const radius = Math.max(5, figureSize * 0.18), foot = -figureSize * 0.4;
        ctx.lineWidth = 2; ctx.strokeStyle = doomed ? '#ff846c' : '#ffcf72'; ctx.fillStyle = '#17251ce8';
        ctx.beginPath(); ctx.ellipse(0, foot, radius, radius * 0.55, 0, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
        if (doomed) {
          ctx.strokeStyle = '#fff1db'; ctx.beginPath(); ctx.moveTo(-3, foot - 3); ctx.lineTo(3, foot + 3);
          ctx.moveTo(3, foot - 3); ctx.lineTo(-3, foot + 3); ctx.stroke();
        } else {
          ctx.fillStyle = '#ffcf72'; ctx.fillRect(-radius, foot + 5, radius * 2 * (40 - forecast.wounds) / 40, 3);
        }
      }
    }
    ctx.restore();
  }
  ctx.restore();
}

/** Shared formation centers; visible figures keep the same scale at every stack size. */
export function regimentLayout(count: number): Array<{ x: number; y: number; size: number }> {
  if (count === 1) return [{ x: 0.5, y: 0.52, size: 0.46 }];
  if (count === 2) return [{ x: 0.25, y: 0.43, size: 0.46 }, { x: 0.75, y: 0.61, size: 0.46 }];
  return [{ x: 0.25, y: 0.35, size: 0.46 }, { x: 0.75, y: 0.35, size: 0.46 }, { x: 0.5, y: 0.73, size: 0.46 }];
}
