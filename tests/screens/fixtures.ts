import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { gzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
import { test as base, expect, type Locator, type Page } from '@playwright/test';

const SCREENSHOT_CSS = fileURLToPath(new URL('./screenshot.css', import.meta.url));
/** A fixed moment for Date, performance.now, timers and animation frames: time moves only when a test advances it. */
const NOW = new Date('2026-03-14T09:00:00Z');

export interface ScreenOptions {
  /** Leave the tutorial unseen, so the first launch opens the first drill. */
  freshInstall?: boolean;
}

/** Opens the game with seeded randomness, a paused clock and no outside network. */
export async function openGame(page: Page, { freshInstall = false }: ScreenOptions = {}): Promise<void> {
  await page.route(url => !['127.0.0.1', 'localhost'].includes(url.hostname), route => route.abort());
  await page.clock.install({ time: NOW });
  await page.clock.pauseAt(new Date(NOW.getTime() + 10_000)); // Paused before the page loads.
  await page.addInitScript(({ freshInstall }) => {
    // mulberry32: the same "random" terrain, AI choices and Horde offers on every run.
    let seed = 0x1b5eed;
    Math.random = () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    if (sessionStorage.getItem('screens-ready')) return; // Keep what the game stored across a reload.
    sessionStorage.setItem('screens-ready', '1');
    localStorage.clear();
    if (!freshInstall) localStorage.setItem('tutorial-complete', '1');
  }, { freshInstall });
  await page.goto('./');
  await page.waitForLoadState('networkidle'); // Unit art arrives in real time; wait for it before time starts.
  await page.evaluate(() => document.fonts.ready);
  // The page's clock starts a variable number of real milliseconds after the pause, and the board's highlights
  // pulse with performance.now(). Step to the same instant on every run so each pulse is caught at the same phase.
  const elapsed = await page.evaluate(() => performance.now());
  expect(elapsed, 'page load took too long for the fixed start time').toBeLessThan(START_MS);
  await page.clock.runFor(Math.ceil(START_MS - elapsed));
  expect(await page.evaluate(() => performance.now())).toBe(Math.ceil(START_MS - elapsed) + elapsed);
}

/** performance.now() at which every test's first screen is shown. */
const START_MS = 5000;

/** Lets marches, assaults, the computer's turn and pending redraws finish on the paused clock. */
export async function settle(page: Page, ms = 4000): Promise<void> {
  await page.clock.runFor(ms);
}

type Target = { type: 'grid'; col: number; row: number; unitIndex: number } | { type: 'quickFormation' | 'endTurn' | 'primary' };

/** The middle of whatever the game's own hit test maps to `target` on the battle canvas, in page coordinates. */
async function boardPoint(page: Page, target: Target): Promise<{ x: number; y: number }> {
  const point = await page.evaluate(target => {
    type Hit = { type: string; pos?: { col: number; row: number }; unitIndex?: number };
    const hook = (window as unknown as { __ibScreens: {
      state: () => { p1Reserve: unknown[]; p2Reserve: unknown[] }; rc: () => unknown; flipped: () => boolean;
      screenToGrid: (rc: unknown, x: number, y: number, flipped: boolean, counts: unknown, state: unknown) => Hit | null;
    } }).__ibScreens;
    const canvas = document.getElementById('game')!.getBoundingClientRect();
    const state = hook.state(), counts = { p1: state.p1Reserve.length, p2: state.p2Reserve.length };
    const matches = (hit: Hit | null) => hit?.type === target.type && (target.type !== 'grid'
      || (hit.pos!.col === target.col && hit.pos!.row === target.row && hit.unitIndex === target.unitIndex));
    const xs: number[] = [], ys: number[] = [];
    for (let y = 0; y < canvas.height; y += 2) for (let x = 0; x < canvas.width; x += 2)
      if (matches(hook.screenToGrid(hook.rc(), x, y, hook.flipped(), counts, state))) { xs.push(x); ys.push(y); }
    if (!xs.length) return null;
    // The hit point nearest the centroid: inside the target even when its area is not a plain rectangle.
    const cx = xs.reduce((a, b) => a + b) / xs.length, cy = ys.reduce((a, b) => a + b) / ys.length;
    let best = 0;
    xs.forEach((x, i) => { if ((x - cx) ** 2 + (ys[i]! - cy) ** 2 < (xs[best]! - cx) ** 2 + (ys[best]! - cy) ** 2) best = i; });
    return { x: canvas.left + xs[best]!, y: canvas.top + ys[best]! };
  }, target);
  if (!point) throw new Error(`Nothing to tap on the board for ${JSON.stringify(target)}`);
  return point;
}

async function tapCanvas(page: Page, target: Target): Promise<void> {
  const point = await boardPoint(page, target);
  await page.touchscreen.tap(point.x, point.y);
  await settle(page, 1000);
}

/** Fails when a board tile or canvas button is off screen or hidden under an overlay such as the coach or a note. */
export async function expectBoardTargetClear(page: Page, target: Target): Promise<void> {
  const point = await boardPoint(page, target);
  const top = await page.evaluate(({ x, y }) => {
    if (x < 0 || y < 0 || x > innerWidth || y > innerHeight) return 'off screen';
    const element = document.elementFromPoint(x, y);
    return element?.id === 'game' ? null : `covered by ${element?.tagName.toLowerCase()}${element?.id ? `#${element.id}` : ''}`;
  }, point);
  expect(top, `${JSON.stringify(target)} at ${Math.round(point.x)},${Math.round(point.y)} should be visible`).toBeNull();
}

/** Taps a board tile: the regiment at `unitIndex` on it, or open ground with -1. */
export const tapTile = (page: Page, col: number, row: number, unitIndex = -1) => tapCanvas(page, { type: 'grid', col, row, unitIndex });
/** Taps a button drawn on the battle canvas. */
export const tapBoardButton = (page: Page, type: 'quickFormation' | 'endTurn' | 'primary') => tapCanvas(page, { type });

/** Taps a map card on the canvas map picker. */
export async function tapMap(page: Page, index: number): Promise<void> {
  const point = await page.evaluate(index => {
    const hook = (window as unknown as { __ibScreens: { mapAt: (x: number, y: number) => number | null } }).__ibScreens;
    const canvas = document.getElementById('game')!.getBoundingClientRect();
    const xs: number[] = [], ys: number[] = [];
    for (let y = 0; y < canvas.height; y += 4) for (let x = 0; x < canvas.width; x += 4)
      if (hook.mapAt(x, y) === index) { xs.push(x); ys.push(y); }
    if (!xs.length) return null;
    return { x: canvas.left + (Math.min(...xs) + Math.max(...xs)) / 2, y: canvas.top + (Math.min(...ys) + Math.max(...ys)) / 2 };
  }, index);
  if (!point) throw new Error(`No map card ${index}`);
  await page.touchscreen.tap(point.x, point.y);
  await settle(page, 1000);
}

/** Reads the battle from the dev-only hook. */
export function battle<T>(page: Page, read: (state: any) => T): Promise<T> {
  return page.evaluate(`(${read.toString()})(window.__ibScreens.state())`) as Promise<T>;
}

/**
 * Fails when an essential control is clipped by the screen edge or covered by something else
 * (an overlay, the coach, a dialog): the topmost element at its centre and at a quarter in from each corner
 * (inside rounded and circular controls too) must be it or inside it.
 */
export async function expectUnobstructed(locator: Locator): Promise<void> {
  await expect(locator).toBeVisible();
  const problem = await locator.evaluate(element => {
    const box = element.getBoundingClientRect();
    const { innerWidth: width, innerHeight: height } = window;
    if (box.left < -0.5 || box.top < -0.5 || box.right > width + 0.5 || box.bottom > height + 0.5)
      return `outside the ${width}×${height} viewport at ${Math.round(box.left)},${Math.round(box.top)} ${Math.round(box.width)}×${Math.round(box.height)}`;
    const dx = box.width / 4, dy = box.height / 4;
    const points = [[box.left + box.width / 2, box.top + box.height / 2], [box.left + dx, box.top + dy], [box.right - dx, box.top + dy],
      [box.left + dx, box.bottom - dy], [box.right - dx, box.bottom - dy]] as const;
    for (const [x, y] of points) {
      const top = document.elementFromPoint(x, y);
      if (!top || (top !== element && !element.contains(top))) {
        const name = top ? `${top.tagName.toLowerCase()}${top.id ? `#${top.id}` : ''}${top.className && typeof top.className === 'string' ? `.${top.className.split(' ').join('.')}` : ''}` : 'nothing';
        return `covered by ${name} at ${Math.round(x)},${Math.round(y)}`;
      }
    }
    return null;
  });
  expect(problem, `${locator} should be fully on screen and on top`).toBeNull();
}

/** Compares the viewport against the committed baseline for this phone size. */
export async function expectScreen(page: Page, name: string): Promise<void> {
  try { await expect(page).toHaveScreenshot(`${name}.png`, { stylePath: SCREENSHOT_CSS }); }
  catch (error) { if (name === 'battle-select' || process.env.DUMP_SCREEN === name) dumpPixels(name); throw error; }
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  expect(overflow, 'the page should not scroll sideways').toBeLessThanOrEqual(0);
}

// TEMPORARY: prints the pixels where this machine's screenshot differs from the baseline, gzipped and base64-encoded,
// so a baseline can be rebuilt exactly from the CI log. To be removed with the next commit.
function dumpPixels(name: string): void {
  const { PNG } = require('playwright-core/lib/utilsBundle') as { PNG: { sync: { read(b: Buffer): { width: number; data: Buffer } } } };
  const info = base.info();
  const actual = PNG.sync.read(readFileSync(info.outputPath(`${name}-actual.png`)));
  const expected = PNG.sync.read(readFileSync(info.outputPath(`${name}-expected.png`)));
  const out: number[] = [];
  for (let i = 0; i < actual.data.length; i += 4) {
    if ([0, 1, 2, 3].every(k => actual.data[i + k] === expected.data[i + k])) continue;
    const p = i / 4;
    out.push(p >>> 16, (p >>> 8) & 255, p & 255, actual.data[i]!, actual.data[i + 1]!, actual.data[i + 2]!, actual.data[i + 3]!);
  }
  const text = gzipSync(Buffer.from(out)).toString('base64');
  console.log(`@@PIX ${info.project.name} ${name} ${out.length / 7} px ${text.length} chars`);
  for (let i = 0; i < text.length; i += 4000) console.log(`@@PIX ${info.project.name} ${i / 4000} ${text.slice(i, i + 4000)}`);
}

export const test = base;
export { expect };
