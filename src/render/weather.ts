// src/render/weather.ts
// Weather on the battlefield, in two layers. The ground layer (puddles, mud, ruts, haze) is painted once per board
// into a cached image and drawn under the highlights, so it never hides where troops can go. The air layer (falling
// rain with splashes, drifting fog) lives on its own transparent canvas over the board, animated at a low frame
// rate: the board itself is not redrawn for it, which keeps phones cool. With reduced motion the air stands still.
import type { GameState, Weather } from '../types';
import { boardToScreen, displayCell } from '../battlefield-view';
import { pixelRatio, type RenderContext } from './context';

type Point = { x: number; y: number };

/** A small repeatable sequence (Park–Miller), so the ground looks the same on every frame and every device. */
function sequence(seed: number): () => number {
  let s = (Math.abs(Math.floor(seed)) % 2147483646) + 1;
  return () => (s = (s * 16807) % 2147483647) / 2147483647;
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

let groundCanvas: HTMLCanvasElement | null = null;
let groundKey = '';

/** Draws the weather's ground: cached, so a redraw costs one image. Call inside the ground's clip. */
export function renderWeatherGround(rc: RenderContext, state: GameState, flipped: boolean): void {
  const weather = state.weather;
  if (!weather) return;
  const key = JSON.stringify([weather, rc.canvas.width, rc.canvas.height, rc.cellSize, rc.gridOffsetX, rc.gridOffsetY, rc.reserveHeight,
    rc.groundScale, rc.cols, rc.rows, flipped, state.grid.map(row => row.map(sq => sq.terrain ?? 'plain'))]);
  if (key !== groundKey || !groundCanvas) {
    groundCanvas ??= document.createElement('canvas');
    groundCanvas.width = rc.canvas.width; groundCanvas.height = rc.canvas.height;
    const ctx = groundCanvas.getContext('2d')!;
    const dpr = rc.canvas.width / rc.width;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, rc.width, rc.height);
    ctx.save();
    clipTo(ctx, fieldOutline(rc));
    paintGround(ctx, rc, state, weather, flipped);
    ctx.restore();
    groundKey = key;
  }
  rc.ctx.drawImage(groundCanvas, 0, 0, rc.width, rc.height);
}

function paintGround(ctx: CanvasRenderingContext2D, rc: RenderContext, state: GameState, weather: Weather, flipped: boolean): void {
  const outline = fieldOutline(rc);
  const top = outline[0]!.y, bottom = outline[2]!.y;
  const wash = ctx.createLinearGradient(0, top, 0, bottom);
  if (weather === 'fog') {
    // Thickest in the distance, thinning towards the viewer.
    wash.addColorStop(0, '#e4ebe8b8'); wash.addColorStop(0.35, '#dfe6e470'); wash.addColorStop(0.75, '#dfe6e430'); wash.addColorStop(1, '#dfe6e418');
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
          if (sequence(track * 97 + step * 13 + (offset > 0 ? 1 : 0))() < 0.3) continue; // worn away here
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
    for (let i = 0; i < spots; i++) {
      const x = cell.x + 0.12 + random() * 0.76, y = cell.y + 0.12 + random() * 0.76;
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
let running = false;
let lastFrame = 0;
let fogSprite: HTMLCanvasElement | null = null;

const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Shows the weather over the board drawn with `rc`, or hides it (null) on screens without a battlefield. */
export function syncWeatherAir(rc: RenderContext, weather: Weather | null | undefined): void {
  air ??= document.getElementById('weather-air') as HTMLCanvasElement | null;
  if (!air) return;
  const show = weather === 'rain' || weather === 'fog';
  air.hidden = !show;
  if (!show) { view = null; running = false; return; }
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
  // Over the board's canvas, wherever the layout has put it in the stage.
  air.style.left = `${rc.canvas.offsetLeft}px`; air.style.top = `${rc.canvas.offsetTop}px`;
  if (reducedMotion()) { if (changed) paintAir(performance.now() / 1000); running = false; return; }
  if (!running) { running = true; requestAnimationFrame(tick); }
}

function tick(timestamp: number): void {
  if (!running || !view) { running = false; return; }
  if (timestamp - lastFrame >= 1000 / (AIR_FPS[view.weather] ?? 12) - 2) { lastFrame = timestamp; paintAir(timestamp / 1000); }
  requestAnimationFrame(tick);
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
  for (let i = 0; i < drops; i++) {
    const seed = sequence(i * 7919 + 17);
    const near = seed(); // 0 far, 1 near: nearer drops are longer, brighter and faster
    const period = 0.75 - near * 0.3, phase = seed() * period;
    const cycle = Math.floor((t + phase) / period), progress = (t + phase) / period - cycle;
    const spot = sequence(i * 104729 + cycle * 31 + 5);
    const landX = left + spot() * (right - left), landY = top + (0.15 + spot() * 0.85) * fall;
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
      ctx.beginPath(); ctx.ellipse(landX, landY, radius, radius * rc.groundScale * 0.45, 0, 0, Math.PI * 2);
      ctx.strokeStyle = `rgba(214, 228, 240, ${(0.42 * (1 - p)).toFixed(3)})`; ctx.lineWidth = 1; ctx.stroke();
    }
  }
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

/** Banks of mist drifting slowly across the field, densest in the distance, each breathing in and out. */
function paintFog(ctx: CanvasRenderingContext2D, rc: RenderContext, t: number): void {
  const sprite = fogPuff();
  const banks = 5 + rc.rows * 3;
  for (let i = 0; i < banks; i++) {
    const seed = sequence(i * 4241 + 11);
    // Depth: most banks lie over the far half, a few roll across the near rows.
    const depth = Math.pow(seed(), 1.6) * (rc.rows + 0.4) - 0.3;
    const width = 1.8 + seed() * 1.8, speed = 0.03 + seed() * 0.04;
    const travel = rc.cols + width * 2;
    const x = ((seed() * travel + t * speed) % travel) - width;
    const alpha = (0.32 + seed() * 0.3) * (1 - depth / (rc.rows + 1) * 0.6) * (0.75 + 0.25 * Math.sin(t * 0.35 + i * 1.7));
    const at = boardToScreen(rc, x + width / 2, depth), unit = scaleAt(rc, depth);
    const w = width * unit, h = w * (0.38 + seed() * 0.16) * rc.groundScale;
    ctx.globalAlpha = Math.max(0, Math.min(1, alpha));
    ctx.drawImage(sprite, at.x - w / 2, at.y - h / 2, w, h);
  }
  ctx.globalAlpha = 1;
}
