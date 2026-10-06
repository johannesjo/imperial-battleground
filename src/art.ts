import type { UnitType, Player } from './types';

let field: HTMLCanvasElement | null = null;
const sprites = new Map<string, HTMLCanvasElement>();
const types: UnitType[] = ['infantry', 'cavalry', 'artillery'];
export const FIGURE_SLOTS = [[0, 0.02], [-0.2, -0.15], [0.2, 0.19], [-0.2, 0.25], [0.2, -0.22]] as const;
export const volleyTime = (regiment: number, figure: number) => 0.18 + (regiment % 3) * 0.025 + figure * 0.015;
export interface FigureMotion { kind: 'march' | 'attack'; progress: number; volleyIndex: number }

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
  const results = await Promise.allSettled([
    load(terrain, 'battlefield-pixel.png'),
    load(atlas, 'troops-imperial.png'),
    load(motion, 'troops-motion.png'),
  ]);
  if (results[0]!.status === 'fulfilled') {
    field = document.createElement('canvas');
    field.width = 270; field.height = 360;
    const ctx = field.getContext('2d')!;
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(terrain, 0, 0, field.width, field.height);
  }
  for (const [frame, source] of [atlas, motion].entries()) {
    if (results[frame + 1]!.status === 'fulfilled') {
      for (const owner of [1, 2] as const) {
        types.forEach((type, column) => {
          const sprite = document.createElement('canvas');
          sprite.width = 96;
          sprite.height = 96;
          const ctx = sprite.getContext('2d')!;
          ctx.imageSmoothingEnabled = false;
          ctx.filter = 'saturate(1.3) contrast(1.08)';
          ctx.drawImage(source, column * source.width / 3, (owner - 1) * source.height / 2,
            source.width / 3, source.height / 2, 0, 0, 96, 96);
          sprites.set(`${owner}-${type}-${frame}`, sprite);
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
  ctx.imageSmoothingEnabled = false;
  if (field) ctx.drawImage(field, x, y, width, height);
  else { ctx.fillStyle = '#79764b'; ctx.fillRect(x, y, width, height); }
  ctx.restore();
}

export function drawRegiment(ctx: CanvasRenderingContext2D, type: UnitType, owner: Player, cx: number, cy: number, size: number, facingRight = false, strength = 3, casualties?: { count: number; progress: number }, motion?: FigureMotion): void {
  ctx.save();
  ctx.imageSmoothingEnabled = false;
  ctx.translate(Math.round(cx), Math.round(cy));
  if (facingRight) ctx.scale(-1, 1);
  // Fixed slots keep survivors in place when their neighbours fall.
  const figureSize = Math.round(size * 0.55);
  for (const i of [4, 1, 0, 2, 3]) {
    const fallen = i >= strength;
    if (fallen && (!casualties || i >= strength + casualties.count || casualties.progress >= 1)) continue;
    const [x, y] = FIGURE_SLOTS[i]!;
    let frame = 0;
    ctx.save();
    ctx.translate(Math.round(x! * size), Math.round(y! * size));
    if (motion && !fallen) {
      const t = motion.progress;
      if (type === 'cavalry') {
        if (t > 0 && t < 1 && (motion.kind === 'march' || (t > 0.18 && t < 0.62))) {
          frame = Math.floor(t * 12 + i * 0.5) % 2;
          ctx.translate(0, -Math.abs(Math.sin(t * Math.PI * 12 + i)) * size * 0.035);
        }
      } else if (motion.kind === 'attack') {
        const sinceShot = t - volleyTime(motion.volleyIndex, i);
        frame = sinceShot > 0.1 && t < 0.94 ? 1 : 0;
        if (sinceShot >= 0 && sinceShot < 0.1) ctx.translate(Math.sin(sinceShot / 0.1 * Math.PI) * size * (type === 'artillery' ? 0.08 : 0.04), 0);
      } else if (type === 'infantry') ctx.translate(0, -Math.abs(Math.sin(t * Math.PI * 8 + i)) * size * 0.025);
    }
    if (fallen) {
      ctx.globalAlpha *= 1 - casualties!.progress;
      ctx.translate(0, casualties!.progress * size * 0.2);
      ctx.rotate(casualties!.progress * 0.9);
    }
    const sprite = sprites.get(`${owner}-${type}-${frame}`) ?? sprites.get(`${owner}-${type}-0`);
    if (sprite) ctx.drawImage(sprite, -Math.round(figureSize / 2), -Math.round(figureSize / 2), figureSize, figureSize);
    else {
      ctx.fillStyle = owner === 1 ? '#72bce5' : '#ed826a';
      ctx.fillRect(-figureSize / 4, -figureSize / 4, figureSize / 2, figureSize / 2);
    }
    ctx.restore();
  }
  ctx.restore();
}

/** Shared by sprite rendering and pointer hit testing. Coordinates are relative to a cell. */
export function regimentLayout(count: number): Array<{ x: number; y: number; size: number }> {
  if (count === 1) return [{ x: 0.5, y: 0.52, size: 0.56 }];
  if (count === 2) return [{ x: 0.25, y: 0.43, size: 0.56 }, { x: 0.75, y: 0.61, size: 0.56 }];
  return [{ x: 0.25, y: 0.35, size: 0.56 }, { x: 0.75, y: 0.35, size: 0.56 }, { x: 0.5, y: 0.73, size: 0.56 }];
}
