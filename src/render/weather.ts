// src/render/weather.ts
// Weather on the battlefield, in two layers. The ground layer (puddles, mud, ruts, haze) is painted into the board's
// cached ground image, under the highlights, so it costs nothing per frame and never hides where troops can go. The air layer (falling
// rain with splashes, drifting fog) lives on its own transparent canvas over the board, animated at a low frame
// rate: the board itself is not redrawn for it, which keeps phones cool. With reduced motion the air stands still.
import type { GameState, Weather } from '../types';
import { boardToScreen, displayCell } from '../battlefield-view';
import { pixelRatio, type RenderContext } from './context';

type Point = { x: number; y: number };

/** A well-mixed number in [0, 1) from two integers (a mulberry32 step), so neighbouring drops, banks and tiles get
 *  unrelated values, the same on every frame and every device. Allocation-free, for the per-frame rain. */
export function hash(a: number, b = 0): number {
  let t = ((Math.imul(a | 0, 0x9e3779b1) ^ Math.imul(b | 0, 0x85ebca77)) + 0x6d2b79f5) | 0;
  t = Math.imul(t ^ (t >>> 15), 1 | t);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

/** Successive hashes of one seed. */
function sequence(seed: number): () => number {
  let n = 0;
  return () => hash(seed, n++);
}

/** The ground's outline, reserve strips included, as renderGround clips it. */
function fieldOutline(rc: RenderContext): Point[] {
  const reserve = rc.reserveHeight / (rc.cellSize * rc.groundScale);
  return [[0, -reserve], [rc.cols, -reserve], [rc.cols, rc.rows + reserve], [0, rc.rows + reserve]]
    .map(([x, y]) => boardToScreen(rc, x!, y!));
}

function clipTo(ctx: CanvasRenderingContext2D, outline: Point[]): void {
  ctx.beginPath();
  outline.forEach((p, i) => i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y));
  ctx.closePath();
  ctx.clip();
}

/** Screen size of one board unit at depth `y`: tiles narrow into the distance. */
function scaleAt(rc: RenderContext, y: number): number {
  return boardToScreen(rc, 1, y).x - boardToScreen(rc, 0, y).x;
}

// --- Ground layer ---

/** Paints the weather's ground onto `ctx`, the board's projected ground cache (screen coordinates), once per board. */
export function paintWeatherGround(ctx: CanvasRenderingContext2D, rc: RenderContext, state: GameState, flipped: boolean): void {
  if (!state.weather) return;
  ctx.save();
  clipTo(ctx, fieldOutline(rc));
  paintGround(ctx, rc, state, state.weather, flipped);
  ctx.restore();
}

function paintGround(ctx: CanvasRenderingContext2D, rc: RenderContext, state: GameState, weather: Weather, flipped: boolean): void {
  const outline = fieldOutline(rc);
  const top = outline[0]!.y, bottom = outline[2]!.y;
  const wash = ctx.createLinearGradient(0, top, 0, bottom);
  if (weather === 'fog') {
    // Thickest in the distance, thinning towards the viewer; light enough that the enemy's ground still reads.
    wash.addColorStop(0, '#e4ebe878'); wash.addColorStop(0.35, '#dfe6e44a'); wash.addColorStop(0.75, '#dfe6e424'); wash.addColorStop(1, '#dfe6e414');
  } else if (weather === 'rain') {
    // Cool, dark and wet, with a faint sheen nearer the viewer.
    wash.addColorStop(0, '#1d2a3a66'); wash.addColorStop(0.6, '#2a3a4a40'); wash.addColorStop(1, '#3d50603a');
  } else {
    wash.addColorStop(0, '#4a321a5c'); wash.addColorStop(1, '#5a3c1e4a');
  }
  ctx.fillStyle = wash;
  ctx.fillRect(0, top, rc.width, bottom - top);
  if (weather === 'fog') return;

  const random = sequence(rc.cols * 977 + rc.rows * 131 + (weather === 'mud' ? 7 : 3));
  if (weather === 'mud') {
    // Two wagon tracks wander across the field: paired wheel ruts, worn in and out of the ground, under the patches.
    ctx.lineCap = 'round';
    for (let track = 0; track < 2; track++) {
      const x0 = (track + 0.5) * rc.cols / 2 + (random() - 0.5) * 0.6, bend = 0.25 + random() * 0.35, wave = 0.8 + random() * 0.6, shift = random() * 6;
      for (const offset of [-0.06, 0.06]) {
        const along = (y: number) => boardToScreen(rc, x0 + offset + Math.sin(y * wave + shift) * bend, y);
        for (let step = 0; step < 30; step++) {
          if (hash(track * 2 + (offset > 0 ? 1 : 0), step) < 0.3) continue; // worn away here
          const a = along(0.05 + step / 30 * (rc.rows - 0.1)), b = along(0.05 + (step + 0.9) / 30 * (rc.rows - 0.1));
          ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y);
          ctx.strokeStyle = '#2b1c0e4d'; ctx.lineWidth = Math.max(1.5, rc.cellSize * 0.022); ctx.stroke();
          ctx.beginPath(); ctx.moveTo(a.x, a.y + 1.5); ctx.lineTo(b.x, b.y + 1.5);
          ctx.strokeStyle = '#b0905c26'; ctx.lineWidth = 1; ctx.stroke();
        }
      }
    }
  }
  for (let row = 0; row < rc.rows; row++) for (let col = 0; col < rc.cols; col++) {
    const terrain = state.grid[row]?.[col]?.terrain;
    if (terrain === 'farmhouse') continue;
    const cell = displayCell(rc, { col, row }, flipped);
    const spots = weather === 'mud' ? (terrain === 'woods' ? 2 : 4) : (terrain === 'woods' ? 1 : 2);
    // In woods the trees stand along the tile's sides, so the ground shows only down the middle.
    const [from, span] = terrain === 'woods' ? [0.3, 0.4] : [0.12, 0.76];
    for (let i = 0; i < spots; i++) {
      const x = cell.x + from + random() * span, y = cell.y + 0.12 + random() * 0.76;
      const size = 0.06 + random() * 0.08;
      if (weather === 'mud' && random() < 0.7) mudPatch(ctx, rc, x, y, size * 1.6, random);
      else puddle(ctx, rc, x, y, size, weather === 'mud');
    }
  }
}

/** A blot of churned mud: overlapping dark lobes with a lighter, wet edge. */
function mudPatch(ctx: CanvasRenderingContext2D, rc: RenderContext, x: number, y: number, size: number, random: () => number): void {
  const centre = boardToScreen(rc, x, y), unit = scaleAt(rc, y);
  const lobes = Array.from({ length: 4 }, () => ({ dx: (random() - 0.5) * size, dy: (random() - 0.5) * size * 0.6, r: size * (0.35 + random() * 0.35) }));
  const shape = () => {
    ctx.beginPath();
    for (const lobe of lobes) {
      const rx = lobe.r * unit, ry = lobe.r * unit * rc.groundScale * 0.8;
      ctx.moveTo(centre.x + lobe.dx * unit + rx, centre.y + lobe.dy * unit * rc.groundScale);
      ctx.ellipse(centre.x + lobe.dx * unit, centre.y + lobe.dy * unit * rc.groundScale, rx, ry, 0, 0, Math.PI * 2);
    }
  };
  shape(); ctx.fillStyle = '#9a7a4a30'; ctx.translate(0, -1.5); ctx.fill(); ctx.translate(0, 1.5);
  shape(); ctx.fillStyle = '#4a3119a0'; ctx.fill();
  shape(); ctx.fillStyle = '#24170a48'; ctx.translate(0, 1); ctx.fill(); ctx.translate(0, -1);
}

/** Standing water: a dark pool catching a pale sky along its far edge. */
function puddle(ctx: CanvasRenderingContext2D, rc: RenderContext, x: number, y: number, size: number, muddy: boolean): void {
  const centre = boardToScreen(rc, x, y), unit = scaleAt(rc, y);
  const rx = size * unit, ry = size * unit * rc.groundScale * 0.55;
  ctx.beginPath(); ctx.ellipse(centre.x, centre.y, rx * 1.15, ry * 1.3, 0, 0, Math.PI * 2);
  ctx.fillStyle = muddy ? '#3a261470' : '#1c262c50'; ctx.fill();
  const water = ctx.createLinearGradient(0, centre.y - ry, 0, centre.y + ry);
  water.addColorStop(0, muddy ? '#7d7f72b0' : '#8798a8b8'); water.addColorStop(0.35, muddy ? '#4a4232b8' : '#3d4d5cb8'); water.addColorStop(1, muddy ? '#2a2114c0' : '#1f2a34c0');
  ctx.beginPath(); ctx.ellipse(centre.x, centre.y, rx, ry, 0, 0, Math.PI * 2);
  ctx.fillStyle = water; ctx.fill();
  ctx.beginPath(); ctx.ellipse(centre.x - rx * 0.15, centre.y - ry * 0.35, rx * 0.55, ry * 0.25, 0, Math.PI * 1.05, Math.PI * 1.95);
  ctx.strokeStyle = '#eef4f855'; ctx.lineWidth = 1; ctx.stroke();
}

// --- Air layer ---

/** Frames per second of the air layer: enough for rain to read as falling; slow fog needs far fewer. Each frame
 *  repaints only this layer, never the board under it. */
const AIR_FPS: Partial<Record<Weather, number>> = { rain: 24, fog: 12 };

interface AirView { rc: RenderContext; weather: Weather }

let air: HTMLCanvasElement | null = null;
let view: AirView | null = null;
/** The pending animation frame, so hiding the layer cancels it and showing it again never starts a second loop. */
let frame: number | null = null;
let lastFrame = 0;
let fogSprite: HTMLCanvasElement | null = null;

/** The moment shown when the air stands still: rain mid-fall, fog banks spread across the field. */
const STILL_TIME = 7.3;

let motionQuery: MediaQueryList | null = null;
const reducedMotion = () => (motionQuery ??= typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null)?.matches ?? false;

/** A full-screen dialog (rules, options) covers the board: no point painting weather under it. */
function covered(): boolean {
  try { return !!document.querySelector('dialog:modal'); } catch { return false; }
}

function stop(): void {
  if (frame !== null) cancelAnimationFrame(frame);
  frame = null;
}

/** Shows the weather over the board drawn with `rc`, or hides it (null) on screens without a battlefield. */
export function syncWeatherAir(rc: RenderContext, weather: Weather | null | undefined): void {
  air ??= document.getElementById('weather-air') as HTMLCanvasElement | null;
  if (!air) return;
  const show = weather === 'rain' || weather === 'fog';
  air.hidden = !show;
  if (!show) { view = null; stop(); return; }
  const dpr = pixelRatio();
  const width = Math.round(rc.width * dpr), height = Math.round(rc.height * dpr);
  const changed = !view || view.weather !== weather || view.rc.cellSize !== rc.cellSize || view.rc.gridOffsetX !== rc.gridOffsetX
    || view.rc.gridOffsetY !== rc.gridOffsetY || view.rc.groundScale !== rc.groundScale || view.rc.reserveHeight !== rc.reserveHeight
    || air.width !== width || air.height !== height;
  view = { rc, weather: weather! };
  if (air.width !== width || air.height !== height) {
    air.width = width; air.height = height;
    air.style.width = `${rc.width}px`; air.style.height = `${rc.height}px`;
  }
  // A new size or board is painted at once, so the layer is never blank while waiting for its next frame.
  // With reduced motion the air is one still frame, always the same one: it never depends on when the board was drawn.
  const still = reducedMotion();
  if (changed) paintAir(still ? STILL_TIME : performance.now() / 1000);
  if (still) { stop(); return; }
  frame ??= requestAnimationFrame(tick);
}

function tick(timestamp: number): void {
  frame = null;
  if (!view) return;
  const interval = 1000 / (AIR_FPS[view.weather] ?? 12);
  // Paced by elapsed time, so 24 fps averages 24 on a 60 Hz screen instead of rounding down to every third frame.
  if (timestamp - lastFrame >= interval && !covered()) {
    lastFrame = Math.max(lastFrame + interval, timestamp - interval);
    paintAir(timestamp / 1000);
  }
  frame = requestAnimationFrame(tick);
}

function paintAir(t: number): void {
  if (!air || !view) return;
  const { rc, weather } = view;
  const ctx = air.getContext('2d')!;
  const dpr = air.width / rc.width;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, rc.width, rc.height);
  ctx.save();
  const outline = fieldOutline(rc);
  clipTo(ctx, outline);
  if (weather === 'rain') paintRain(ctx, rc, outline, t);
  else paintFog(ctx, rc, t);
  ctx.restore();
}

/** Stateless rain: each drop's place in its fall follows from the time alone, so frames need no bookkeeping. */
function paintRain(ctx: CanvasRenderingContext2D, rc: RenderContext, outline: Point[], t: number): void {
  const top = outline[0]!.y, bottom = outline[2]!.y;
  const left = Math.min(...outline.map(p => p.x)), right = Math.max(...outline.map(p => p.x));
  const drops = Math.round(Math.min(220, 70 + (right - left) * (bottom - top) / 2200));
  const fall = bottom - top;
  const streaks = [new Path2D(), new Path2D(), new Path2D()];
  ctx.lineCap = 'round';
  ctx.strokeStyle = '#d6e4f0'; ctx.lineWidth = 1;
  for (let i = 0; i < drops; i++) {
    const near = hash(i, 1); // 0 far, 1 near: nearer drops are longer, brighter and faster
    const period = 0.75 - near * 0.3, phase = hash(i, 2) * period;
    const cycle = Math.floor((t + phase) / period), progress = (t + phase) / period - cycle;
    // Each fall lands somewhere new.
    const landX = left + hash(i, 1000 + cycle * 2) * (right - left), landY = top + (0.15 + hash(i, 1001 + cycle * 2) * 0.85) * fall;
    const length = 7 + near * 13, slant = 0.28;
    const span = Math.max(fall * 0.35, landY - top + length);
    if (progress < 0.82) {
      // Falling: from above the field to the landing point, leaning with the wind.
      const p = progress / 0.82, y = landY - span * (1 - p);
      const x = landX + slant * (landY - y);
      const path = streaks[near < 0.33 ? 0 : near < 0.66 ? 1 : 2]!;
      path.moveTo(x + slant * length, y - length); path.lineTo(x, y);
    } else {
      // Landed: a ring spreads on the ground and fades.
      const p = (progress - 0.82) / 0.18;
      const radius = (2 + near * 4) * (0.4 + p);
      ctx.globalAlpha = 0.42 * (1 - p);
      ctx.beginPath(); ctx.ellipse(landX, landY, radius, radius * rc.groundScale * 0.45, 0, 0, Math.PI * 2); ctx.stroke();
    }
  }
  ctx.globalAlpha = 1;
  const styles = [['#c6d4e030', 1], ['#d4e0ea48', 1.2], ['#e2ecf466', 1.5]] as const;
  streaks.forEach((path, i) => { ctx.strokeStyle = styles[i]![0]; ctx.lineWidth = styles[i]![1]; ctx.stroke(path); });
}

/** A soft, flattened puff of mist, drawn once and stretched into each bank. */
function fogPuff(): HTMLCanvasElement {
  if (fogSprite) return fogSprite;
  fogSprite = document.createElement('canvas');
  fogSprite.width = 256; fogSprite.height = 128;
  const ctx = fogSprite.getContext('2d')!;
  ctx.scale(1, 0.5);
  const glow = ctx.createRadialGradient(128, 128, 0, 128, 128, 128);
  glow.addColorStop(0, 'rgba(236, 241, 239, 1)'); glow.addColorStop(0.45, 'rgba(236, 241, 239, 0.55)'); glow.addColorStop(1, 'rgba(236, 241, 239, 0)');
  ctx.fillStyle = glow; ctx.fillRect(0, 0, 256, 256);
  return fogSprite;
}

/** Banks of mist drifting slowly across the field, densest in the distance, each breathing in and out. Kept light:
 *  the layer sits over the attack highlights and forecast labels, which must stay readable. */
function paintFog(ctx: CanvasRenderingContext2D, rc: RenderContext, t: number): void {
  const sprite = fogPuff();
  const banks = 4 + rc.rows * 2;
  for (let i = 0; i < banks; i++) {
    // Depth: most banks lie over the far half; now and then one rolls nearer.
    const depth = Math.pow(hash(i, 11), 1.6) * (rc.rows + 0.4) - 0.3;
    const width = 1.8 + hash(i, 12) * 1.8, speed = 0.03 + hash(i, 13) * 0.04;
    const travel = rc.cols + width * 2;
    const x = ((hash(i, 14) * travel + t * speed) % travel) - width;
    const alpha = (0.14 + hash(i, 15) * 0.14) * (1 - depth / (rc.rows + 1) * 0.6) * (0.75 + 0.25 * Math.sin(t * 0.35 + i * 1.7));
    const at = boardToScreen(rc, x + width / 2, depth), unit = scaleAt(rc, depth);
    const w = width * unit, h = w * (0.38 + hash(i, 16) * 0.16) * rc.groundScale;
    ctx.globalAlpha = Math.max(0, Math.min(1, alpha));
    ctx.drawImage(sprite, at.x - w / 2, at.y - h / 2, w, h);
  }
  ctx.globalAlpha = 1;
}
