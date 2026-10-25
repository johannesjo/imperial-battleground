// src/render/context.ts
// The render context (canvas size, board scale and bar heights) and the shared render state:
// animation time, the tutorial coach focus and the lined-up primary action.
import { GROUND_SCALE } from '../battlefield-view';
import type { Position } from '../types';
import { GRID_COLS, GRID_ROWS } from '../types';

// The single source of truth for render state: other modules read these live bindings and change them only through the setters.
// Animation state (set from the view loop)
export let animTime = 0;
export function setAnimTime(t: number): void { animTime = t; }

/** What the tutorial coach points at: tiles to tap, the player's reserve strip, the main button. */
export interface CoachFocus { readonly tiles: readonly Position[]; readonly units?: readonly string[]; readonly reserve?: boolean; readonly endTurn?: boolean; readonly exitLabel?: boolean }
export let coachFocus: CoachFocus | null = null;
export function setCoachFocus(focus: CoachFocus | null): void { coachFocus = focus; }
/** While an attack or move is lined up, the main button under the thumb carries it out instead of ending the turn. */
/** `warn`: the order is ready but costs more than it gains, such as an assault that loses more than it deals. */
export interface PrimaryAction { readonly label: string; readonly short: string; readonly ready: boolean; readonly warn?: boolean }
export let primaryAction: PrimaryAction | null = null;
export function setPrimaryAction(action: PrimaryAction | null): void { primaryAction = action; }
/** How many of the selection's own orders (Form square, Stand to) sit in the phone's bottom bar, beside the main button. */
export let barOrders = 0;
export function setBarOrders(count: number): void { barOrders = count; }

/** Pixel density for the canvas, capped at 2: sharper 3× screens cost more than twice the fill work for no visible gain. */
export function pixelRatio(): number { return Math.min(2, window.devicePixelRatio || 1); }

export interface RenderContext {
  deployment: boolean;
  mobile: boolean;
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  width: number;
  height: number;
  cellSize: number;
  groundScale: number;
  gridOffsetX: number;
  gridOffsetY: number;
  reserveHeight: number;
  /** Extra troop scale so regiments stay legible on narrow phone boards. */
  unitScale: number;
  statusBarHeight: number;
  buttonBarHeight: number;
  /** The board's size: 3 by 4, or 5 by 5 on the Open Field. */
  cols: number;
  rows: number;
}

/** Phones held sideways; matches the landscape layout in index.html. */
export const LANDSCAPE_PHONE_QUERY = '(orientation: landscape) and (max-height: 599px)';
/** Phones in either orientation; matches the phone layout in index.html. */
export const PHONE_QUERY = `(max-width: 899px), ${LANDSCAPE_PHONE_QUERY}`;

export function createRenderContext(canvas: HTMLCanvasElement, deployment = false, cols = GRID_COLS, rows = GRID_ROWS): RenderContext {
  const ctx = canvas.getContext('2d')!;
  const dpr = pixelRatio();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
  const w = canvas.width / dpr;
  const h = canvas.height / dpr;

  const mobile = window.matchMedia(PHONE_QUERY).matches;
  // Landscape phones have little height: slimmer bars and reserve strips leave room for the battlefield.
  const short = window.matchMedia(LANDSCAPE_PHONE_QUERY).matches;
  const statusBarHeight = short ? 22 : mobile ? 28 : 36;
  const buttonBarHeight = short ? 46 : 48;
  // Taller reserve strips on phones keep two-row reserves from shrinking into specks.
  const reserveHeight = short ? (deployment ? clamp(Math.round(h * 0.2), 60, 92) : clamp(Math.round(h * 0.13), 44, 92))
    : mobile ? clamp(Math.round(h * 0.15), 92, 120) : 90;

  const availableHeight = h - statusBarHeight * 2 - buttonBarHeight - reserveHeight * 2;
  const availableWidth = w - (mobile ? 8 : 28);
  // Use extra height on tall phones without shrinking troops on shorter screens. A board held back by the screen's
  // width (the Open Field's five columns on a portrait phone) may stand up to square tiles, so troops get the room.
  const groundScale = mobile ? Math.max(0.56, Math.min(MAX_PHONE_GROUND_SCALE,
    availableHeight / (rows * Math.max(1, Math.floor(availableWidth / cols))))) : GROUND_SCALE;

  const cellSize = Math.min(
    Math.floor(availableWidth / cols),
    Math.max(36, Math.floor(availableHeight / (rows * groundScale)))
  );
  // Portrait phones draw troops larger, the more so on narrow tiles, so regiments stay legible on the Open Field's wider
  // board. Landscape tiles are too short for that.
  const unitScale = mobile ? short ? 1.15 : clamp(1.15 * Math.sqrt(NARROW_TILE / cellSize), 1.15, MAX_PHONE_UNIT_SCALE) : 1;

  const gridWidth = cellSize * cols;
  const totalGridHeight = cellSize * rows * groundScale + reserveHeight * 2;

  const gridOffsetX = Math.floor((w - gridWidth) / 2);
  const gridOffsetY = statusBarHeight + Math.floor((h - statusBarHeight * 2 - buttonBarHeight - totalGridHeight) / 2);

  return { deployment, mobile, canvas, ctx, width: w, height: h, cellSize, groundScale, gridOffsetX, gridOffsetY, reserveHeight, unitScale, statusBarHeight, buttonBarHeight, cols, rows };
}

/** Phone tiles may stand up to square when the board's width holds it back. */
const MAX_PHONE_GROUND_SCALE = 1;
/** Tiles narrower than this (in CSS pixels) draw their troops larger on phones. */
const NARROW_TILE = 110;
/** At most this much larger: a tile of three regiments still keeps its troops off the neighbouring tiles. */
const MAX_PHONE_UNIT_SCALE = 1.35;

export function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}
