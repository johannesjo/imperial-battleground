import type { UnitType, Player } from './types';

let field: HTMLCanvasElement | null = null;
const sprites = new Map<string, HTMLCanvasElement>();
const types: UnitType[] = ['infantry', 'cavalry', 'artillery'];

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
  const results = await Promise.allSettled([
    load(terrain, 'battlefield-pixel.png'),
    load(atlas, 'troops-imperial.png'),
  ]);
  if (results[0]!.status === 'fulfilled') {
    field = document.createElement('canvas');
    field.width = 270; field.height = 360;
    const ctx = field.getContext('2d')!;
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(terrain, 0, 0, field.width, field.height);
  }
  if (results[1]!.status === 'fulfilled') {
    for (const owner of [1, 2] as const) {
      types.forEach((type, column) => {
        const sprite = document.createElement('canvas');
        sprite.width = 96;
        sprite.height = 96;
        const ctx = sprite.getContext('2d')!;
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(atlas, column * atlas.width / 3, (owner - 1) * atlas.height / 2,
          atlas.width / 3, atlas.height / 2, 0, 0, 96, 96);
        sprites.set(`${owner}-${type}`, sprite);
      });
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

export function drawRegiment(ctx: CanvasRenderingContext2D, type: UnitType, owner: Player, cx: number, cy: number, size: number, facingRight = false, strength = 3, casualties?: { count: number; progress: number }): void {
  const sprite = sprites.get(`${owner}-${type}`);
  ctx.save();
  ctx.imageSmoothingEnabled = false;
  ctx.translate(Math.round(cx), Math.round(cy));
  if (facingRight) ctx.scale(-1, 1);
  // Fixed slots keep survivors in place when their neighbours fall.
  const slots = [[0, 0.12], [-0.3, 0.12], [0.3, 0.12], [-0.15, -0.22], [0.15, -0.22]];
  const figureSize = Math.round(size * 0.55);
  for (const i of [3, 4, 1, 0, 2]) {
    const fallen = i >= strength;
    if (fallen && (!casualties || i >= strength + casualties.count || casualties.progress >= 1)) continue;
    const [x, y] = slots[i]!;
    ctx.save();
    ctx.translate(Math.round(x! * size), Math.round(y! * size));
    if (fallen) {
      ctx.globalAlpha *= 1 - casualties!.progress;
      ctx.translate(0, casualties!.progress * size * 0.2);
      ctx.rotate(casualties!.progress * 0.9);
    }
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
  if (count === 2) return [{ x: 0.28, y: 0.5, size: 0.56 }, { x: 0.72, y: 0.5, size: 0.56 }];
  return [{ x: 0.27, y: 0.36, size: 0.56 }, { x: 0.73, y: 0.36, size: 0.56 }, { x: 0.5, y: 0.73, size: 0.56 }];
}
