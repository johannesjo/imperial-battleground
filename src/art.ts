import type { UnitType, Player } from './types';

let field: HTMLCanvasElement | null = null;
export let artRevision = 0;
const sprites = new Map<string, HTMLCanvasElement>();
const shadows = new Map<string, HTMLCanvasElement>();
const spriteBounds = new Map<string, { left: number; top: number; right: number; bottom: number }>();
const types: UnitType[] = ['infantry', 'cavalry', 'artillery'];
// Packed regions in the 1086×1448 marching atlas: blue/red stride, then blue/red passing.
// Explicit bounds keep long barrels inside their sprite and preserve aspect ratio.
// Region coordinates are in the original atlas pixels (art-source/*.png); the shipped sheets are
// downscaled, so they are scaled by the loaded image's width over this (see regionScale).
const REGION_ATLAS_WIDTH = 1086;
const regionScale = (image: HTMLImageElement) => image.width / REGION_ATLAS_WIDTH;
const MARCH_REGIONS = [
  [[59, 29, 197, 336], [337, 50, 332, 325], [678, 105, 394, 267]],
  [[63, 384, 184, 331], [338, 403, 330, 322], [679, 458, 394, 266]],
  [[81, 751, 152, 323], [334, 752, 329, 323], [678, 807, 388, 273]],
  [[85, 1098, 153, 316], [334, 1099, 329, 321], [680, 1154, 390, 265]],
] as const;
// Rows: blue north/south, red north/south. Packed crops avoid neighbouring swords.
const DIRECTION_REGIONS = [
  [
    [[146, 60, 122, 326], [445, 0, 173, 382], [747, 78, 300, 306]],
    [[140, 464, 138, 295], [443, 382, 176, 374], [743, 450, 312, 304]],
    [[145, 784, 122, 324], [441, 756, 179, 353], [747, 804, 300, 303]],
    [[139, 1157, 138, 291], [444, 1109, 176, 339], [742, 1142, 314, 303]],
  ],
  [
    [[147, 52, 134, 341], [438, 7, 182, 385], [728, 76, 332, 320]],
    [[132, 459, 142, 302], [445, 392, 180, 366], [727, 456, 331, 309]],
    [[143, 784, 137, 337], [434, 758, 190, 360], [726, 797, 336, 324]],
    [[142, 1157, 133, 284], [440, 1118, 180, 330], [727, 1149, 331, 297]],
  ],
] as const;
export const FIGURE_SLOTS = [[0, 0.02], [-0.2, -0.15], [0.2, 0.19], [-0.2, 0.25], [0.2, -0.22]] as const;
/** Infantry square: one face per side, bayonets outward, the officer in the middle. */
const SQUARE_SLOTS = [[0, -0.2], [-0.25, 0.03], [0.25, 0.03], [0, 0.25], [0, 0.04]] as const;
const SQUARE_FACING: readonly TroopFacing[] = ['north', 'west', 'east', 'south', 'south'];
const SQUARE_DRAW_ORDER = [0, 1, 2, 4, 3];
const DRAW_ORDER = [4, 1, 0, 2, 3];
export const figureSlot = (i: number, square?: boolean) => (square ? SQUARE_SLOTS : FIGURE_SLOTS)[i]!;
export const figureFacing = (i: number, facing: TroopFacing, square?: boolean) => square ? SQUARE_FACING[i]! : facing;
const viewOf = (facing: TroopFacing) => facing === 'north' || facing === 'south' ? `-${facing}` : '';

/** The square's trampled ground and bristling bayonet hedge, drawn beneath the figures. */
function drawSquareGround(ctx: CanvasRenderingContext2D, owner: Player, size: number): void {
  // The frame runs through the figures' feet, which stand about 0.22 sizes below their slots.
  const w = size * 0.27, h = size * 0.23, spike = size * 0.06;
  const light = owner === 1 ? '#d8efff' : '#ffe0d4';
  ctx.save();
  ctx.translate(0, size * 0.245);
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  ctx.beginPath(); ctx.rect(-w, -h, w * 2, h * 2);
  ctx.fillStyle = owner === 1 ? '#2d5f8a55' : '#8a362d55'; ctx.fill();
  // Bayonet points bristle outward from every face.
  const bayonets = new Path2D();
  for (let k = -2; k <= 2; k++) {
    const x = k * w / 2.5, y = k * h / 2.5;
    bayonets.moveTo(x, -h); bayonets.lineTo(x, -h - spike * 0.7);
    bayonets.moveTo(x, h); bayonets.lineTo(x, h + spike * 0.7);
    bayonets.moveTo(-w, y); bayonets.lineTo(-w - spike, y);
    bayonets.moveTo(w, y); bayonets.lineTo(w + spike, y);
  }
  for (const [color, width] of [['#0d1418d9', Math.max(3.5, size * 0.04)], [light, Math.max(1.5, size * 0.018)]] as const) {
    ctx.strokeStyle = color; ctx.lineWidth = width;
    ctx.stroke(); ctx.stroke(bayonets);
  }
  ctx.restore();
}
export const IMPACT_TIME = 0.48;
export const MUSKET_FLIGHT = 0.045;
// Muskets fire a coordinated salvo; slower cannonballs launch earlier to arrive with it.
export const volleyTime = (regiment: number, figure: number, type: UnitType) => type === 'infantry' || type === 'warriors'
  ? IMPACT_TIME - MUSKET_FLIGHT : 0.18 + (regiment % 3) * 0.025 + figure * 0.015;
// Defenders that hold their tile answer once the assault has landed, before anyone moves off.
export const RETURN_VOLLEY = 0.585;
export const RETURN_IMPACT = RETURN_VOLLEY + MUSKET_FLIGHT;
/** A short ripple along the defending line; each ball still lands one musket flight after its shot. */
export const returnVolleyTime = (regiment: number, figure: number) => RETURN_VOLLEY + (regiment % 3) * 0.008 + figure * 0.003;
export type TroopFacing = 'north' | 'south' | 'east' | 'west';
/** `return`: a defender firing back after the assault. */
export interface FigureMotion { kind: 'march' | 'attack' | 'return'; progress: number; volleyIndex: number }
/** When a figure in a firing motion pulls the trigger. */
export const shotTime = (motion: FigureMotion, figure: number, type: UnitType) => motion.kind === 'return'
  ? returnVolleyTime(motion.volleyIndex, figure) : volleyTime(motion.volleyIndex, figure, type);

/** Shared frame selection keeps each moving figure and its cast shadow in step. */
export function figureFrame(type: UnitType, motion: FigureMotion | undefined, figure: number, facing: TroopFacing = 'west'): number {
  if (!motion || motion.progress <= 0 || motion.progress >= 1) return 0;
  const t = motion.progress;
  if (motion.kind === 'march') return 2 + Math.floor(t * 4 + figure * 0.5) % 2;
  if (type === 'cavalry') return motion.kind === 'attack' && t > 0.18 && t < 0.62
    ? (facing === 'north' || facing === 'south' ? 2 : 0) + Math.floor(t * 12 + figure * 0.5) % 2 : 0;
  return t - shotTime(motion, figure, type) > 0.1 && t < 0.94 ? 1 : 0;
}

function load(image: HTMLImageElement, path: string): Promise<void> {
  return new Promise((resolve, reject) => {
    image.onload = () => resolve();
    image.onerror = () => reject(new Error(`Cannot load artwork: ${path}`));
    image.src = `${(import.meta as ImportMeta & { env: { BASE_URL: string } }).env.BASE_URL}art/${path}`;
  });
}

function cacheSprite(key: string, sprite: HTMLCanvasElement): void {
  sprites.set(key, sprite);
  if (/-0(?:-|$)/.test(key)) {
    const pixels = sprite.getContext('2d')!.getImageData(0, 0, sprite.width, sprite.height).data;
    let left = sprite.width, top = sprite.height, right = 0, bottom = 0;
    for (let y = 0; y < sprite.height; y++) for (let x = 0; x < sprite.width; x++) {
      if (pixels[(y * sprite.width + x) * 4 + 3]! < 32) continue;
      left = Math.min(left, x); top = Math.min(top, y);
      right = Math.max(right, x + 1); bottom = Math.max(bottom, y + 1);
    }
    if (right > left) spriteBounds.set(key, { left, top, right, bottom });
  }
  const shadow = document.createElement('canvas'); shadow.width = sprite.width; shadow.height = sprite.height;
  const ctx = shadow.getContext('2d')!;
  ctx.drawImage(sprite, 0, 0); ctx.globalCompositeOperation = 'source-in';
  ctx.fillStyle = '#172018'; ctx.fillRect(0, 0, shadow.width, shadow.height);
  // Soften at atlas resolution once instead of filtering every figure every frame.
  const softened = document.createElement('canvas'); softened.width = shadow.width; softened.height = shadow.height;
  const softCtx = softened.getContext('2d')!;
  softCtx.filter = 'blur(3px)'; softCtx.drawImage(shadow, 0, 0);
  shadows.set(key, softened);
}

export async function loadArt(): Promise<void> {
  const terrain = new Image();
  const atlas = new Image();
  const motion = new Image();
  const march = new Image();
  const directional = ['troops-painted-directions-v1.webp', 'troops-painted-directions-march-v1.webp', 'troops-painted-directions-passing-v1.webp'].map(path => ({ path, image: new Image() }));
  const results = await Promise.allSettled([
    load(terrain, 'battlefield-painted-v2.webp'),
    load(atlas, 'troops-painted-v1.webp'),
    load(motion, 'troops-painted-motion-v1.webp'),
    load(march, 'troops-painted-march-v1.webp'),
    ...directional.map(asset => load(asset.image, asset.path)),
  ]);
  if (results[0]!.status === 'fulfilled') {
    field = document.createElement('canvas');
    field.width = terrain.width; field.height = terrain.height;
    const ctx = field.getContext('2d')!;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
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
            const baseline = type === 'cavalry' ? 246 : 230, k = regionScale(source);
            ctx.drawImage(source, sx * k, sy * k, width * k, height * k, (256 - width * scale) / 2, baseline - height * scale, width * scale, height * scale);
          } else {
            ctx.drawImage(source, column * source.width / 3, (owner - 1) * source.height / 2,
              source.width / 3, source.height / 2, 0, 0, 256, 256);
          }
          cacheSprite(`${owner}-${type}-${frame}`, sprite);
        });
      }
    }
  }
  directional.forEach(({ image }, atlas) => {
    if (results[atlas + 4]!.status !== 'fulfilled') return;
    DIRECTION_REGIONS[atlas === 0 ? 0 : 1]!.forEach((row, index) => row.forEach(([sx, sy, width, height], column) => {
      const sprite = document.createElement('canvas'); sprite.width = sprite.height = 256;
      const ctx = sprite.getContext('2d')!;
      ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
      const scale = 0.64, baseline = column === 1 ? 246 : 230, k = regionScale(image);
      ctx.drawImage(image, sx * k, sy * k, width * k, height * k, (256 - width * scale) / 2, baseline - height * scale, width * scale, height * scale);
      cacheSprite(`${index < 2 ? 1 : 2}-${types[column]}-${atlas === 0 ? 0 : atlas + 1}-${index % 2 ? 'south' : 'north'}`, sprite);
    }));
  });
  // Placeholder Native warriors until they have their own painted atlas (see PAINTED-ARTWORK.md).
  for (const [key, sprite] of [...sprites]) {
    const match = /^([12])-infantry-(.+)$/.exec(key);
    if (match) cacheSprite(`${match[1]}-warriors-${match[2]}`, warpaint(sprite));
  }
  artRevision++;
  for (const result of results) {
    if (result.status === 'rejected') console.warn(result.reason);
  }
}

export function drawTerrain(ctx: CanvasRenderingContext2D, x: number, y: number, width: number, height: number): void {
  ctx.save();
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  if (field) {
    // Crop to cover instead of squeezing the grass into each destination's proportions.
    const scale = Math.max(width / field.width, height / field.height);
    const sourceWidth = width / scale, sourceHeight = height / scale;
    ctx.drawImage(field, (field.width - sourceWidth) / 2, (field.height - sourceHeight) / 2,
      sourceWidth, sourceHeight, x, y, width, height);
  }
  else { ctx.fillStyle = '#79764b'; ctx.fillRect(x, y, width, height); }
  ctx.restore();
}

/** Placeholder Native dress from the musketeer and cavalry sprites: breeches, belts, gaiters and
 *  boots become buckskin leggings and moccasins, the hat dark hair; the team-coloured coat stays so
 *  the sides remain clear, and so do chestnut horses. Feathers mark the head. */
function warpaint(source: HTMLCanvasElement): HTMLCanvasElement {
  const out = document.createElement('canvas'); out.width = source.width; out.height = source.height;
  const ctx = out.getContext('2d')!;
  ctx.drawImage(source, 0, 0);
  const image = ctx.getImageData(0, 0, out.width, out.height), px = image.data, scale = out.width / 256;
  // The head is the first row with a wide opaque run, so a raised sabre or musket tip doesn't count.
  let head: { y: number; x: number } | null = null;
  for (let y = 0; y < out.height && !head; y++) {
    let run = 0;
    for (let x = 0; x < out.width; x++) {
      run = px[(y * out.width + x) * 4 + 3]! >= 128 ? run + 1 : 0;
      if (run >= 12 * scale) { head = { y, x: x - run / 2 }; break; }
    }
  }
  const hair = (head?.y ?? 0) + 20 * scale;
  for (let i = 0; i < px.length; i += 4) {
    if (px[i + 3]! < 8) continue;
    const r = px[i]!, g = px[i + 1]!, b = px[i + 2]!;
    const light = (Math.max(r, g, b) + Math.min(r, g, b)) / 510;
    // Navy and crimson coats keep the team colour, chestnut and bay horses their coat.
    if (b - Math.max(r, g) > 10 || (r - g > 70 && r - b > 70) || (r > g && g > b && r - b > 50 && light < 0.55)) continue;
    const y = Math.floor(i / 4 / out.width);
    // Dark hair under the hat line; elsewhere every other tone becomes tanned hide.
    const [tr, tg, tb] = y < hair && light < 0.4 ? [44, 30, 22] : [116 + 130 * light, 76 + 100 * light, 42 + 60 * light];
    px[i] = r + (tr - r) * 0.85; px[i + 1] = g + (tg - g) * 0.85; px[i + 2] = b + (tb - b) * 0.85;
  }
  ctx.putImageData(image, 0, 0);
  if (head) {
    // Two eagle feathers, white with dark tips, tied at the crown.
    for (const tilt of [0.45, -0.1]) {
      ctx.save();
      ctx.translate(head.x, head.y + 7 * scale); ctx.rotate(tilt);
      ctx.fillStyle = '#f3ead6'; ctx.strokeStyle = '#3a2a1c'; ctx.lineWidth = 1.5 * scale;
      ctx.beginPath(); ctx.ellipse(0, -15 * scale, 4.5 * scale, 16 * scale, 0, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      ctx.fillStyle = '#2b2018';
      ctx.beginPath(); ctx.ellipse(0, -27 * scale, 3.5 * scale, 5 * scale, 0, 0, Math.PI * 2); ctx.fill();
      ctx.restore();
    }
  }
  return out;
}

const nativeDress = new WeakMap<HTMLCanvasElement, HTMLCanvasElement>();
function painted(sprite: HTMLCanvasElement): HTMLCanvasElement {
  let out = nativeDress.get(sprite);
  if (!out) { out = warpaint(sprite); nativeDress.set(sprite, out); }
  return out;
}

/** Horde honours: Elites glow; the Guard also wears gilded armour and carries a standard. */
/** 'native' paints cavalry as mounted braves, with the same placeholder dress as the warriors. */
export type RegimentFlair = 'elite' | 'guard' | 'native';

const gilded = new WeakMap<HTMLCanvasElement, HTMLCanvasElement>();
const haloed = { elite: new WeakMap<HTMLCanvasElement, HTMLCanvasElement>(), guard: new WeakMap<HTMLCanvasElement, HTMLCanvasElement>() };
const HALO_PAD = 32;

/** Bakes the honour glow around a sprite once, so frames draw one image instead of a live shadow blur. */
function honoured(sprite: HTMLCanvasElement, flair: 'elite' | 'guard'): HTMLCanvasElement {
  let out = haloed[flair].get(sprite);
  if (out) return out;
  out = document.createElement('canvas'); out.width = sprite.width + HALO_PAD * 2; out.height = sprite.height + HALO_PAD * 2;
  const ctx = out.getContext('2d')!;
  const body = flair === 'guard' ? gild(sprite) : sprite;
  // Draw the body far off-canvas so only its offset shadow, the glow, lands on the canvas.
  ctx.shadowColor = flair === 'guard' ? '#ffcf5acc' : '#ffe1a080';
  ctx.shadowBlur = sprite.width * (flair === 'guard' ? 0.1 : 0.07);
  ctx.shadowOffsetX = out.width * 2;
  ctx.drawImage(body, HALO_PAD - out.width * 2, HALO_PAD);
  ctx.shadowColor = 'transparent';
  ctx.drawImage(body, HALO_PAD, HALO_PAD);
  haloed[flair].set(sprite, out);
  return out;
}
/** Guard dress: pale trim and metal turn to gold and bay horses to dark chargers; coats keep the team colour. */
function gild(sprite: HTMLCanvasElement): HTMLCanvasElement {
  let gold = gilded.get(sprite);
  if (gold) return gold;
  gold = document.createElement('canvas'); gold.width = sprite.width; gold.height = sprite.height;
  const ctx = gold.getContext('2d')!;
  ctx.drawImage(sprite, 0, 0);
  const image = ctx.getImageData(0, 0, gold.width, gold.height), px = image.data;
  for (let i = 0; i < px.length; i += 4) {
    if (px[i + 3]! < 8) continue;
    const r = px[i]!, g = px[i + 1]!, b = px[i + 2]!;
    const max = Math.max(r, g, b), min = Math.min(r, g, b), light = (max + min) / 510, chroma = (max - min) / 255;
    const pale = Math.max(0, Math.min(1, (light - 0.55) / 0.25)) * Math.max(0, 1 - chroma / 0.25);
    const bay = r > g && g >= b && r - b > 50 && light < 0.6 ? Math.min(1, (r - b - 50) / 40) : 0;
    if (pale > 0) {
      px[i] = r + (255 * light * 1.05 - r) * pale;
      px[i + 1] = g + (205 * light - g) * pale;
      px[i + 2] = b + (80 * light - b) * pale;
    } else if (bay > 0) {
      const dark = 1 - 0.68 * bay;
      px[i] = r * dark; px[i + 1] = g * dark * 0.95; px[i + 2] = b * dark * 0.95;
    }
  }
  ctx.putImageData(image, 0, 0);
  gilded.set(sprite, gold);
  return gold;
}

/** A crimson swallow-tailed guidon with a gold disc, carried by the lead rider and streaming behind.
 *  Drawn in the figure's own frame, so it mirrors with the sprite. */
function drawGuidon(ctx: CanvasRenderingContext2D, size: number, wave: number): void {
  const poleX = size * 0.1, top = -size * 0.72, base = -size * 0.12;
  const w = size * 0.26, h = size * 0.15, sway = Math.sin(wave) * size * 0.012;
  ctx.save();
  ctx.lineCap = 'round';
  ctx.strokeStyle = '#2b1d10'; ctx.lineWidth = Math.max(2, size * 0.022);
  ctx.beginPath(); ctx.moveTo(poleX, base); ctx.lineTo(poleX, top); ctx.stroke();
  ctx.strokeStyle = '#d9a63a'; ctx.lineWidth = Math.max(1, size * 0.012); ctx.stroke();
  ctx.fillStyle = '#ffd36e'; ctx.beginPath(); ctx.arc(poleX, top - size * 0.012, Math.max(1.5, size * 0.016), 0, Math.PI * 2); ctx.fill();
  ctx.beginPath();
  ctx.moveTo(poleX, top + size * 0.01);
  ctx.quadraticCurveTo(poleX + w * 0.5, top + sway, poleX + w, top + size * 0.01 + sway);
  ctx.lineTo(poleX + w * 0.72, top + h / 2 + size * 0.01);
  ctx.lineTo(poleX + w, top + h + size * 0.01 - sway);
  ctx.quadraticCurveTo(poleX + w * 0.5, top + h + size * 0.01 - sway, poleX, top + h + size * 0.01);
  ctx.closePath();
  ctx.fillStyle = '#9c1d24'; ctx.fill();
  ctx.strokeStyle = '#ffd36e'; ctx.lineWidth = Math.max(1, size * 0.008); ctx.stroke();
  ctx.fillStyle = '#ffd36e';
  ctx.beginPath(); ctx.arc(poleX + w * 0.36, top + h / 2 + size * 0.01, h * 0.24, 0, Math.PI * 2); ctx.fill();
  ctx.restore();
}

/** Visible idle figures only: transparent atlas padding and vacant slots do not count. */
export function regimentBounds(type: UnitType, owner: Player, size: number, facing: TroopFacing, strength: number, square?: boolean) {
  const figureSize = Math.round(size * 0.55), origin = -Math.round(figureSize / 2);
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (let i = 0; i < strength; i++) {
    const [x, y] = figureSlot(i, square), face = figureFacing(i, facing, square);
    const bounds = spriteBounds.get(`${owner}-${type}-0${viewOf(face)}`) ?? spriteBounds.get(`${owner}-${type}-0`)
      ?? { left: 64, top: 64, right: 192, bottom: 192 };
    const x1 = origin + bounds.left / 256 * figureSize, x2 = origin + bounds.right / 256 * figureSize;
    const y1 = origin + bounds.top / 256 * figureSize, y2 = origin + bounds.bottom / 256 * figureSize;
    const cx = Math.round(x * size), cy = Math.round(y * size);
    left = Math.min(left, cx + (face === 'east' ? -x2 : x1));
    right = Math.max(right, cx + (face === 'east' ? -x1 : x2));
    top = Math.min(top, cy + y1); bottom = Math.max(bottom, cy + y2);
  }
  if (square && strength > 0) {
    // The bayonet frame (see drawSquareGround) reaches beyond the figures.
    const reach = size * 0.33, base = size * 0.245;
    left = Math.min(left, -reach); right = Math.max(right, reach);
    top = Math.min(top, base - size * 0.272); bottom = Math.max(bottom, base + size * 0.272);
  }
  return strength > 0 ? { left, top, right, bottom } : { left: 0, top: 0, right: 0, bottom: 0 };
}

export function drawRegiment(ctx: CanvasRenderingContext2D, type: UnitType, owner: Player, cx: number, cy: number, size: number, facing: TroopFacing = 'west', strength = 3, casualties?: { count: number; progress: number }, motion?: FigureMotion, forecast?: { remaining: number; wounds: number; hp: number }, flair?: RegimentFlair, square?: boolean): void {
  ctx.save();
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.translate(cx, cy);
  const regimentFacing = facing;
  // Fixed slots keep survivors in place when their neighbours fall.
  const figureSize = Math.round(size * 0.55);
  if (square && strength > 0) drawSquareGround(ctx, owner, size);
  // Cast all shadows first, onto the ground, not across the next figure's body.
  for (let i = 0; i < strength; i++) {
    const facing = figureFacing(i, regimentFacing, square), facingRight = facing === 'east', view = viewOf(facing);
    const shadow = shadows.get(`${owner}-${type}-${figureFrame(type, motion, i, facing)}${view}`) ?? shadows.get(`${owner}-${type}-0${view}`) ?? shadows.get(`${owner}-${type}-${figureFrame(type, motion, i, facing)}`) ?? shadows.get(`${owner}-${type}-0`);
    if (!shadow) continue;
    const [x, y] = figureSlot(i, square);
    ctx.save();
    ctx.translate(x * size, y * size + figureSize * 0.41);
    if (facingRight) ctx.scale(-1, 1);
    // Sunlight always comes from the upper left, even when the sprites face right.
    ctx.transform(1, 0, facingRight ? 0.62 : -0.62, 0.26, 0, 0);
    ctx.globalAlpha *= 0.3;
    ctx.drawImage(shadow, -figureSize / 2, -figureSize * 0.91, figureSize, figureSize);
    ctx.restore();
  }
  for (const i of square ? SQUARE_DRAW_ORDER : DRAW_ORDER) {
    const fallen = i >= strength;
    if (fallen && (!casualties || i >= strength + casualties.count || casualties.progress >= 1)) continue;
    const facing = figureFacing(i, regimentFacing, square), facingRight = facing === 'east', view = viewOf(facing);
    const [x, y] = figureSlot(i, square);
    const frame = fallen ? 0 : figureFrame(type, motion, i, facing);
    ctx.save();
    ctx.translate(Math.round(x! * size), Math.round(y! * size));
    if (facingRight) ctx.scale(-1, 1);
    if (motion && !fallen) {
      const t = motion.progress;
      if (motion.kind === 'march') {
        const envelope = Math.min(1, t / 0.12, (1 - t) / 0.12);
        const stride = Math.sin(t * Math.PI * 4 + i * Math.PI * 0.5) * envelope;
        const lift = type === 'artillery' ? 0.006 : type === 'cavalry' ? 0.025 : 0.018;
        ctx.translate(0, -Math.abs(stride) * size * lift);
      } else if (type === 'cavalry') {
        if (motion.kind === 'attack' && t > 0.18 && t < 0.62) {
          const envelope = Math.min(1, (t - 0.18) / 0.06, (0.62 - t) / 0.06);
          ctx.translate(0, -Math.abs(Math.sin(t * Math.PI * 12 + i)) * size * 0.035 * envelope);
        }
      } else {
        const sinceShot = t - shotTime(motion, i, type);
        if (sinceShot >= 0 && sinceShot < 0.1) {
          const recoil = Math.sin(sinceShot / 0.1 * Math.PI) * size * (type === 'artillery' ? 0.08 : 0.04);
          ctx.translate(view ? 0 : recoil, view ? recoil * (facing === 'north' ? 1 : -1) : 0);
        }
      }
    }
    if (fallen) {
      ctx.globalAlpha *= 1 - casualties!.progress;
      ctx.translate(0, casualties!.progress * size * 0.2);
      ctx.rotate(casualties!.progress * 0.9);
    }
    const sprite = sprites.get(`${owner}-${type}-${frame}${view}`) ?? sprites.get(`${owner}-${type}-0${view}`) ?? sprites.get(`${owner}-${type}-${frame}`) ?? sprites.get(`${owner}-${type}-0`);
    if (forecast && i >= forecast.remaining) ctx.globalAlpha *= 0.5;
    if (sprite && flair && flair !== 'native' && !fallen) {
      const pad = HALO_PAD / sprite.width * figureSize;
      ctx.drawImage(honoured(sprite, flair), -Math.round(figureSize / 2) - pad, -Math.round(figureSize / 2) - pad, figureSize + pad * 2, figureSize + pad * 2);
    } else if (sprite) ctx.drawImage(flair === 'guard' ? gild(sprite) : flair === 'native' ? painted(sprite) : sprite, -Math.round(figureSize / 2), -Math.round(figureSize / 2), figureSize, figureSize);
    else {
      ctx.fillStyle = owner === 1 ? '#72bce5' : '#ed826a';
      ctx.fillRect(-figureSize / 4, -figureSize / 4, figureSize / 2, figureSize / 2);
    }
    if (flair === 'guard' && i === 0 && !fallen) drawGuidon(ctx, figureSize, (motion?.progress ?? 0) * Math.PI * 6);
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
          ctx.fillStyle = '#ffcf72'; ctx.fillRect(-radius, foot + 5, radius * 2 * (forecast.hp - forecast.wounds) / forecast.hp, 3);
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
  // Two regiments take the left and middle slots, so the right third stays open ground to tap
  // when moving a third regiment in.
  const slots = [{ x: 1 / 6, y: 0.52, size: 0.46 }, { x: 0.5, y: 0.52, size: 0.46 }, { x: 5 / 6, y: 0.52, size: 0.46 }];
  return count === 2 ? slots.slice(0, 2) : slots;
}
