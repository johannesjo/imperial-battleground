// src/renderer.ts
import type { GameState, Player, Position, Scenario, SquarePreview, Unit, UnitType } from './types';
import { animatedTroops, troopPoses, troopFacing, IMPACT_TIME } from './battle-animation';
import type { BattleAnimation, TroopPose } from './battle-animation';
import { boardToScreen, screenToBoard, GROUND_SCALE } from './battlefield-view';
import { canReadyDeployment } from './deployment';
import { sortedReserve } from './game-state';
import { enemyControl, feinting, isFast } from './rules';
import type { MoveForecast } from './forecast';
import { defenceOrder, figureHp, isBrave, isElite, isGuard, isNative } from './combat';
import { armyName, coordinate } from './feedback';
import { drawTerrain, drawRegiment, regimentBounds, regimentLayout, figureSlot, figureFacing, volleyTime, MUSKET_FLIGHT, artRevision, type RegimentFlair } from './art';
import { assaultVerb, FARMHOUSE_COVER, GRID_COLS, GRID_ROWS, HILL_GUN_POWER, VETERAN_XP, WOODS_COVER } from './types';
import {
  COLORS, themeFont, monoFont, playerColor, playerColorLight,
  drawTextWithShadow, roundRect,
  drawRadialGradientBg, drawLaurelWreath, drawShieldEmblem, drawDecorativeLine,
} from './theme';

const flairOf = (unit: Unit): RegimentFlair | undefined => isGuard(unit) ? 'guard' : isBrave(unit) ? 'native' : isElite(unit) ? 'elite' : undefined;

// Animation state (set from main.ts)
export let animTime = 0;
export function setAnimTime(t: number): void { animTime = t; }

/** What the tutorial coach points at: tiles to tap, the player's reserve strip, the main button. */
export interface CoachFocus { readonly tiles: readonly Position[]; readonly units?: readonly string[]; readonly reserve?: boolean; readonly endTurn?: boolean; readonly exitLabel?: boolean }
let coachFocus: CoachFocus | null = null;
export function setCoachFocus(focus: CoachFocus | null): void { coachFocus = focus; }
/** While an attack or move is lined up, the main button under the thumb carries it out instead of ending the turn. */
export interface PrimaryAction { readonly label: string; readonly short: string; readonly ready: boolean }
let primaryAction: PrimaryAction | null = null;
export function setPrimaryAction(action: PrimaryAction | null): void { primaryAction = action; }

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
}

/** Phones held sideways; matches the landscape layout in index.html. */
export const LANDSCAPE_PHONE_QUERY = '(orientation: landscape) and (max-height: 599px)';
/** Phones in either orientation; matches the phone layout in index.html. */
export const PHONE_QUERY = `(max-width: 899px), ${LANDSCAPE_PHONE_QUERY}`;

export function createRenderContext(canvas: HTMLCanvasElement, deployment = false): RenderContext {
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
  const unitScale = mobile ? 1.15 : 1;

  const availableHeight = h - statusBarHeight * 2 - buttonBarHeight - reserveHeight * 2;
  const availableWidth = w - (mobile ? 8 : 28);
  // Use extra height on tall phones without shrinking troops on shorter screens.
  const groundScale = mobile ? Math.max(0.56, Math.min(0.84,
    availableHeight / (GRID_ROWS * Math.max(1, Math.floor(availableWidth / GRID_COLS))))) : GROUND_SCALE;

  const cellSize = Math.min(
    Math.floor(availableWidth / GRID_COLS),
    Math.max(36, Math.floor(availableHeight / (GRID_ROWS * groundScale)))
  );

  const gridWidth = cellSize * GRID_COLS;
  const totalGridHeight = cellSize * GRID_ROWS * groundScale + reserveHeight * 2;

  const gridOffsetX = Math.floor((w - gridWidth) / 2);
  const gridOffsetY = statusBarHeight + Math.floor((h - statusBarHeight * 2 - buttonBarHeight - totalGridHeight) / 2);

  return { deployment, mobile, canvas, ctx, width: w, height: h, cellSize, groundScale, gridOffsetX, gridOffsetY, reserveHeight, unitScale, statusBarHeight, buttonBarHeight };
}

// --- Main render ---

export function render(
  rc: RenderContext,
  state: GameState,
  validMoves: Position[],
  validAttacks: Position[],
  flipped: boolean,
  selectedUnitIds: string[] = [],
  selectedSquares: Position[] = [],
  animation: BattleAnimation | null = null,
  animationProgress = 0,
  squarePreviews: Map<string, SquarePreview> = new Map(),
  plannedTarget: Position | null = null,
  computerRunning = false,
  movePreview: MoveForecast | null = null,
  assaultCandidates: string[] = [],
  endTurnReady = false
): void {
  const { ctx, width, height } = rc;

  // Radial gradient background
  drawRadialGradientBg(ctx, width, height);

  const topPlayer: 1 | 2 = flipped ? 1 : 2;
  const bottomPlayer: 1 | 2 = flipped ? 2 : 1;
  renderStatusBar(rc, state, topPlayer, 0, flipped);
  renderStatusBar(rc, state, bottomPlayer, height - rc.buttonBarHeight - rc.statusBarHeight, flipped);

  const topReserveY = rc.gridOffsetY;
  const bottomReserveY = rc.gridOffsetY + rc.reserveHeight + rc.cellSize * GRID_ROWS * rc.groundScale;


  const gridTop = rc.gridOffsetY + rc.reserveHeight;
  // While one of your regiments on the field is selected, hatch the ground the enemy line controls.
  const selectingField = state.phase === 'playing' && !animation && !computerRunning && !plannedTarget && selectedSquares.length > 0 &&
    state.grid.some(row => row.some(sq => sq.units.some(u => u.owner === state.currentPlayer && selectedUnitIds.includes(u.id))));
  const control = selectingField ? enemyControl(state, state.currentPlayer) : [];
  // Selected regiments that could still move from that ground are pinned (native troops never are): their tile is marked more boldly.
  const pinned = control.filter(pos => state.grid[pos.row]![pos.col]!.units.some(u => selectedUnitIds.includes(u.id) && !isNative(u) && !u.hasMoved && (!u.hasAttacked || feinting(state, u))));
  renderGround(rc, state, plannedTarget ? [] : validMoves, plannedTarget ? [plannedTarget] : validAttacks, flipped, control, pinned);
  renderCellLabels(rc, state, flipped);
  if (movePreview && !animation) {
    const points = movePreview.route.map(p => boardToScreen(rc, (flipped ? 2 - p.col : p.col) + 0.5, (flipped ? p.row : 3 - p.row) + 0.5));
    ctx.save(); ctx.strokeStyle = ctx.fillStyle = movePreview.exposed ? '#f5b277' : '#d1ecc0'; ctx.lineWidth = 3;
    ctx.setLineDash([6, 5]); ctx.beginPath();
    points.forEach((p, i) => i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)); ctx.stroke(); ctx.setLineDash([]);
    const end = points.at(-1)!, previous = points.at(-2);
    if (previous) {
      ctx.save(); ctx.translate(end.x, end.y); ctx.rotate(Math.atan2(end.y - previous.y, end.x - previous.x));
      ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(-11, -6); ctx.lineTo(-11, 6); ctx.closePath(); ctx.fill(); ctx.restore();
    }
    ctx.restore();
  }
  renderFlags(rc, gridTop, flipped);
  const reserveStarts = new Map<string, TroopPose>();
  const entering = animation ? new Set(animation.after.grid.flat().flatMap(sq => sq.units.map(u => u.id))) : new Set<string>();
  const reserveState = animation && !animation.attack ? animation.before : state;
  for (const top of [true, false]) {
    const player = top ? topPlayer : bottomPlayer;
    const reserve = sortedReserve(reserveState, player);
    if (animation) for (const slot of reserveUnitLayout(rc, reserve.length, top)) {
      const unit = reserve[slot.index]!;
      const point = screenToBoard(rc, slot.x, slot.y);
      reserveStarts.set(unit.id, { unit, ...point, size: slot.size / (rc.cellSize * rc.unitScale), opacity: 1, facing: top ? 'south' : 'north' });
    }
    renderReserve(rc, reserveState, player, top ? topReserveY : bottomReserveY, selectedUnitIds, entering, animation && !animation.attack ? state : undefined, animationProgress);
  }
  const poses = animation ? animatedTroops(animation, animationProgress, flipped, reserveStarts) : [...troopPoses(state, flipped).values()];
  if (!animation && plannedTarget) {
    const tx = (flipped ? 2 - plannedTarget.col : plannedTarget.col) + 0.5;
    const ty = (flipped ? plannedTarget.row : 3 - plannedTarget.row) + 0.5;
    for (const pose of poses) if (squarePreviews.get(`${plannedTarget.col},${plannedTarget.row}`)?.pools?.some(p => p.unitId === pose.unit.id)) {
      pose.facing = troopFacing(tx - pose.x, ty - pose.y, pose.facing);
    }
  }
  const targetPreview = plannedTarget ? squarePreviews.get(`${plannedTarget.col},${plannedTarget.row}`) : undefined;
  if (targetPreview && !animation) for (const ghost of targetPreview.retreatGhosts ?? []) {
    // Make room in the forecast formation so incoming ghosts do not overlap its occupants.
    const layout = regimentLayout(ghost.formationSize);
    state.grid[ghost.to.row]![ghost.to.col]!.units.forEach((unit, index) => {
      const pose = poses.find(p => p.unit.id === unit.id), slot = layout[index];
      if (pose && slot) {
        pose.x = (flipped ? 2 - ghost.to.col : ghost.to.col) + slot.x;
        pose.y = (flipped ? ghost.to.row : 3 - ghost.to.row) + slot.y;
      }
    });
  }
  const frontId = plannedTarget ? defenceOrder(state.grid[plannedTarget.row]![plannedTarget.col]!.units)[0]?.id : undefined;
  if (targetPreview && plannedTarget && !animation) renderFiringPreview(rc, poses, targetPreview, plannedTarget, flipped);
  renderTroops(rc, poses, gridTop, selectedUnitIds, flipped, animation ? undefined : targetPreview, frontId, animation ? [] : assaultCandidates, state.cards?.feint);
  if (targetPreview && !animation) renderRetreatPreview(rc, poses, targetPreview, flipped);
  // The tutorial outline goes under the forecast labels so it never hides their numbers.
  if (coachFocus && !animation) renderCoachFocus(rc, coachFocus, flipped, poses);
  for (const [key, preview] of squarePreviews) {
    const [col, row] = key.split(',').map(Number);
    if (plannedTarget && (col !== plannedTarget.col || row !== plannedTarget.row)) continue;
    const pos = gridCellScreen(rc, { col: col!, row: row! }, gridTop, flipped);
    renderInlinePreview(ctx, preview, pos.x, pos.y, rc.cellSize * (0.9 + 0.1 * ((flipped ? row! : 3 - row!) + 0.5) / 4), !!plannedTarget && col === plannedTarget.col && row === plannedTarget.row, rc.cellSize * rc.groundScale);
  }




  if (animation?.attack) renderBattleEffects(rc, animation, animationProgress, gridTop, flipped, poses);

  // Deployment hint when board is empty and current player has reserve units
  const currentReserve = state.currentPlayer === 1 ? state.p1Reserve : state.p2Reserve;
  const hasUnitsOnGrid = state.grid.some(row =>
    row.some(sq => sq.units.some(u => u.owner === state.currentPlayer))
  );
  if (!hasUnitsOnGrid && currentReserve.length > 0 && !animation && selectedUnitIds.length === 0 && !coachFocus) {
    const gridCenterX = rc.gridOffsetX + (rc.cellSize * GRID_COLS) / 2;
    const gridCenterY = gridTop + (rc.cellSize * GRID_ROWS * rc.groundScale) / 2;

    ctx.save();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    // Background panel
    const panelW = Math.min(300, width - 40);
    const panelH = 62;
    ctx.fillStyle = '#14231ef2';
    roundRect(ctx, gridCenterX - panelW / 2, gridCenterY - panelH / 2, panelW, panelH, 8);
    ctx.fill();
    ctx.strokeStyle = '#cbb27c80'; ctx.lineWidth = 1; ctx.stroke();

    // Scale with the panel so narrow screens keep a margin around the text.
    const hintSize = Math.min(16, panelW / 18.5);
    ctx.font = themeFont(hintSize, 'bold');
    drawTextWithShadow(ctx, 'Tap a regiment in your reserve', gridCenterX, gridCenterY - 12, COLORS.text);
    ctx.font = themeFont(hintSize - 2);
    ctx.fillStyle = COLORS.textMuted;
    ctx.fillText('then tap your home row to deploy', gridCenterX, gridCenterY + 14, panelW - 16);

    ctx.restore();
  }

  renderButtons(rc, state, animation ? 'RESOLVING…' : computerRunning ? 'ENEMY TURN' : null, endTurnReady);
}

/** Pulsing gold outlines with a bobbing pointer on whatever the tutorial asks the player to tap. */
function renderCoachFocus(rc: RenderContext, focus: CoachFocus, flipped: boolean, poses: TroopPose[]): void {
  const { ctx } = rc;
  const pulse = 0.5 + 0.5 * Math.sin(animTime * 4);
  const outline = (corners: Array<{ x: number; y: number }>, pointer: boolean) => {
    ctx.save();
    ctx.beginPath();
    corners.forEach((p, i) => i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y));
    ctx.closePath();
    ctx.shadowColor = '#ffd36e'; ctx.shadowBlur = 10 + pulse * 10;
    ctx.strokeStyle = `rgba(255, 216, 120, ${0.65 + pulse * 0.35})`; ctx.lineWidth = 2.5 + pulse * 1.5;
    ctx.setLineDash([10, 6]); ctx.lineDashOffset = -animTime * 18; ctx.stroke();
    ctx.restore();
    if (!pointer) return;
    const x = (corners[0]!.x + corners[1]!.x) / 2, y = corners[0]!.y - 14 + pulse * 6;
    ctx.save();
    ctx.shadowColor = '#000a'; ctx.shadowBlur = 6;
    ctx.fillStyle = '#ffd877'; ctx.strokeStyle = '#3b2f17'; ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.moveTo(x, y + 12); ctx.lineTo(x - 10, y); ctx.lineTo(x - 4, y); ctx.lineTo(x - 4, y - 9);
    ctx.lineTo(x + 4, y - 9); ctx.lineTo(x + 4, y); ctx.lineTo(x + 10, y); ctx.closePath();
    ctx.fill(); ctx.stroke();
    ctx.restore();
  };
  // Individual regiments, so the right one is tapped on a crowded tile.
  for (const pose of poses) if (focus.units?.includes(pose.unit.id)) {
    const { unit } = pose;
    const { x: cx, y: cy } = boardToScreen(rc, pose.x, pose.y);
    const b = regimentBounds(unit.type, unit.owner, pose.size * rc.cellSize * rc.unitScale, pose.facing, unit.level, unit.square);
    const left = Math.round(cx) + b.left - 6, top = Math.round(cy) + b.top - 6, right = Math.round(cx) + b.right + 6, bottom = Math.round(cy) + b.bottom + 6;
    outline([{ x: left, y: top }, { x: right, y: top }, { x: right, y: bottom }, { x: left, y: bottom }], true);
  }
  const inset = 0.05;
  for (const tile of focus.tiles) {
    const x = flipped ? GRID_COLS - 1 - tile.col : tile.col, y = flipped ? tile.row : GRID_ROWS - 1 - tile.row;
    outline([[x + inset, y + inset], [x + 1 - inset, y + inset], [x + 1 - inset, y + 1 - inset], [x + inset, y + 1 - inset]]
      .map(([bx, by]) => boardToScreen(rc, bx!, by!)), true);
  }
  if (focus.reserve) {
    const depth = rc.reserveHeight / (rc.cellSize * rc.groundScale);
    outline([[0.04, GRID_ROWS + 0.08], [GRID_COLS - 0.04, GRID_ROWS + 0.08], [GRID_COLS - 0.04, GRID_ROWS + depth - 0.08], [0.04, GRID_ROWS + depth - 0.08]]
      .map(([bx, by]) => boardToScreen(rc, bx!, by!)), true);
  }
  if (focus.endTurn) {
    const b = battleButtons(rc);
    outline([{ x: b.x - 3, y: b.y - 3 }, { x: b.x + b.endWidth + 3, y: b.y - 3 }, { x: b.x + b.endWidth + 3, y: b.y + b.height + 3 }, { x: b.x - 3, y: b.y + b.height + 3 }], false);
  }
}

// --- Status Bar ---

/** An online opponent's name, and picture once it has loaded, shown on their army's status bar in place of "RED ARMY". */
export interface ArmyBadge { name: string; picture: HTMLImageElement | null }
let armyBadges: Partial<Record<Player, ArmyBadge>> = {};
export function setArmyBadges(badges: Partial<Record<Player, ArmyBadge>>): void { armyBadges = badges; }

/** `text` cut with an ellipsis to fit `max` pixels in the current font. */
function fitText(ctx: CanvasRenderingContext2D, text: string, max: number): string {
  if (ctx.measureText(text).width <= max) return text;
  const chars = [...text];
  while (chars.length > 1 && ctx.measureText(`${chars.join('')}…`).width > max) chars.pop();
  return `${chars.join('').trimEnd()}…`;
}

function renderStatusBar(rc: RenderContext, state: GameState, player: Player, y: number, _flipped: boolean): void {
  const { ctx, width } = rc;
  const current = state.currentPlayer === player;
  const span = barSpan(rc, 14);
  const left = span.x, right = span.x + span.width;
  const bar = ctx.createLinearGradient(0, y, width, y);
  bar.addColorStop(0, '#101b19'); bar.addColorStop(0.5, current ? '#2d382a' : '#1d2822'); bar.addColorStop(1, '#101b19');
  ctx.fillStyle = bar; ctx.fillRect(0, y, width, rc.statusBarHeight);
  ctx.fillStyle = '#c9b17a26'; ctx.fillRect(left, y + rc.statusBarHeight - 1, right - left, 1);
  const mid = y + rc.statusBarHeight / 2;
  ctx.fillStyle = playerColorLight(player); ctx.fillRect(left, mid - 6, 5, 12);
  const status = state.phase === 'deployment' ? (current ? 'DEPLOY YOUR ARMY' : 'FORMATION HIDDEN') : current ? `${state.actionPoints} ATTACK ORDER${state.actionPoints === 1 ? '' : 'S'} LEFT` : `TURN ${state.turnNumber}`;
  ctx.textBaseline = 'middle';
  ctx.font = monoFont(11);
  const statusWidth = ctx.measureText(status).width;
  const badge = armyBadges[player];
  let labelX = left + 13;
  const picture = badge?.picture;
  if (picture?.complete && picture.naturalWidth) {
    const size = rc.statusBarHeight - 8, cx = labelX + size / 2;
    ctx.save();
    ctx.beginPath(); ctx.arc(cx, mid, size / 2, 0, Math.PI * 2); ctx.clip();
    ctx.drawImage(picture, labelX, mid - size / 2, size, size);
    ctx.restore();
    ctx.strokeStyle = '#c9b17a99'; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.arc(cx, mid, size / 2, 0, Math.PI * 2); ctx.stroke();
    labelX += size + 6;
  }
  ctx.font = monoFont(12, 'bold'); ctx.textAlign = 'left';
  ctx.fillText(badge ? fitText(ctx, badge.name, right - statusWidth - 12 - labelX) : player === 1 ? 'BLUE ARMY' : 'RED ARMY', labelX, mid);
  ctx.textAlign = 'right'; ctx.fillStyle = current ? '#f3d392' : '#9da591';
  ctx.font = monoFont(11);
  ctx.fillText(status, right, mid);
}

// --- Reserve Panel ---

function renderReserve(rc: RenderContext, state: GameState, player: Player, y: number, selectedUnitIds: string[] = [], entering: ReadonlySet<string> = new Set(), after?: GameState, progress = 1): void {
  const { ctx } = rc;
  const top = y < rc.height / 2;
  const depth = rc.reserveHeight / (rc.cellSize * rc.groundScale);
  const near = top ? -depth : GRID_ROWS;
  const far = near + depth;
  const corners = [[0, near], [GRID_COLS, near], [GRID_COLS, far], [0, far]]
    .map(([x, y]) => boardToScreen(rc, x!, y!));
  ctx.save(); ctx.beginPath();
  corners.forEach((p, i) => i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y));
  ctx.closePath(); ctx.clip();
  ctx.fillStyle = '#17271d30'; ctx.fill();
  ctx.strokeStyle = '#c4ba8270'; ctx.lineWidth = 1.5; ctx.stroke(); ctx.restore();
  const reserve = sortedReserve(state, player);
  const hidden = state.phase === 'deployment' && state.currentPlayer !== player;
  ctx.fillStyle = '#d2d0b4'; ctx.font = monoFont(9); ctx.textAlign = 'center'; ctx.textBaseline = 'top';
  ctx.fillText(hidden ? (rc.cellSize * GRID_COLS < 200 ? 'FORMATION HIDDEN' : 'OPPONENT FORMATION HIDDEN') : reserve.length ? 'RESERVE' : 'RESERVE · EMPTY', rc.width / 2, y + 3, rc.cellSize * GRID_COLS - 8);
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
    if (selectedUnitIds.includes(unit.id)) {
      const bounds = regimentBounds(unit.type, player, size, facing, unit.level);
      ctx.strokeStyle = '#78f3ff'; ctx.lineWidth = 2;
      ctx.strokeRect(x + bounds.left - 3, cy + bounds.top - 3,
        bounds.right - bounds.left + 6, bounds.bottom - bounds.top + 6);
    }
  }
}

// --- Grid ---

const COMPACT_BONUS: Record<string, string> = {
  'combined-arms-2': 'CA',
  'combined-arms-3': 'CA+',
  'flanking-2': 'FL',
  'flanking-3': 'FL+',
  'cavalry-charge': 'CH',
};

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function drawBottomLabel(ctx: CanvasRenderingContext2D, text: string, color: string, x: number, y: number, cellSize: number): void {
  const fontSize = clamp(cellSize * 0.14, 12, 16);
  ctx.font = monoFont(fontSize, 'bold');
  ctx.textAlign = 'center';
  ctx.textBaseline = 'bottom';
  const textWidth = ctx.measureText(text).width;
  const pad = 3;
  const stripH = fontSize + pad * 2;
  ctx.fillStyle = 'rgba(0, 0, 0, 0.65)';
  roundRect(ctx, x + (cellSize - textWidth) / 2 - pad, y + cellSize - stripH, textWidth + pad * 2, stripH, 3);
  ctx.fill();
  ctx.fillStyle = color;
  ctx.fillText(text, x + cellSize / 2, y + cellSize - pad);
}

function drawTopLabel(ctx: CanvasRenderingContext2D, text: string, color: string, x: number, y: number, cellSize: number): void {
  const fontSize = clamp(cellSize * 0.11, 10, 13);
  ctx.font = monoFont(fontSize, 'bold');
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  const textWidth = ctx.measureText(text).width;
  const pad = 2;
  const stripH = fontSize + pad * 2;
  ctx.fillStyle = 'rgba(0, 0, 0, 0.65)';
  roundRect(ctx, x + (cellSize - textWidth) / 2 - pad, y, textWidth + pad * 2, stripH, 3);
  ctx.fill();
  ctx.fillStyle = color;
  ctx.fillText(text, x + cellSize / 2, y + pad);
}

function renderInlinePreview(ctx: CanvasRenderingContext2D, preview: SquarePreview, x: number, y: number, cellSize: number, planned = false, rowHeight = cellSize * GROUND_SCALE): void {
  y += rowHeight - cellSize;
  if (preview.type === 'move') {
    drawBottomLabel(ctx, 'MOVE HERE', '#fff', x, y, cellSize);
  } else if (preview.type === 'attack') {
    const outcome = `${preview.casualties ?? 0} lost · ${preview.retreatCount ? 'FALL BACK' : preview.corneredCount ? 'CORNERED' : 'STANDS'}`;
    // Once attackers are chosen, the target itself says how to carry the assault out.
    const lines = planned ? [...preview.pools?.length && primaryAction?.ready ? [`TAP TO ${assaultVerb(preview.pools.map(p => p.type))}`] : [], outcome]
      : [`${preview.healthDamage ?? 0} dmg · ${preview.casualties ?? 0} lost`, [preview.retreatCount && `${preview.retreatCount} fall back`,
        preview.corneredCount && `${preview.corneredCount} cornered`].filter(Boolean).join(' · ') || 'No fallback'];
    const note = preview.bonuses?.includes('cavalry-charge') ? 'Charge +6 dmg'
      : preview.terrainNotes?.some(n => n.startsWith('Woods')) ? `Cover −${WOODS_COVER} dmg`
      : preview.terrainNotes?.some(n => n.startsWith('Farmhouse')) ? `Cover −${FARMHOUSE_COVER} dmg`
      : preview.terrainNotes?.some(n => n.startsWith('Dug in')) ? `Dug in −${WOODS_COVER} dmg`
      : preview.terrainNotes?.some(n => n.startsWith('Hill')) ? `Hill +${HILL_GUN_POWER} dmg`
      : preview.bonuses?.some(b => b.startsWith('flanking')) ? 'Flanking bonus' : '';
    if (note && !planned) lines.push(note);
    // Lines far too wide for the tile split at their separators while the rows still fit its height;
    // the rest shrink to 9px before fillText squeezes them.
    let fontSize = Math.max(9, Math.min(11, cellSize / 10));
    ctx.font = monoFont(fontSize, 'bold');
    const limit = cellSize - 10;
    const fits = (line: string) => ctx.measureText(line).width * 9 / fontSize <= limit * 1.15;
    const whole = lines.map((text, i) => ({ text, headline: i === 0 }));
    const split = lines.flatMap((line, i) => (fits(line) ? [line] : line.split(' · ')).map(text => ({ text, headline: i === 0 })));
    const rows = split.length * 12 + 4 <= rowHeight - 4 ? split : whole;
    const widest = Math.max(...rows.map(row => ctx.measureText(row.text).width));
    if (widest > limit) fontSize = Math.max(9, fontSize * limit / widest);
    const h = rows.length * (fontSize + 3) + 4;
    ctx.fillStyle = '#17211aee'; ctx.fillRect(x + 3, y + cellSize - h - 2, cellSize - 6, h);
    ctx.font = monoFont(fontSize, 'bold'); ctx.textAlign = 'center'; ctx.textBaseline = 'top';
    rows.forEach((row, i) => {
      ctx.fillStyle = row.headline ? '#fff1ca' : '#ddc898';
      ctx.fillText(row.text, x + cellSize / 2, y + cellSize - h + i * (fontSize + 3), limit);
    });
  } else if (preview.type === 'selected') {
    const lineShots = preview.lineShots ?? 0;
    const gunShots = preview.gunShots ?? 0;
    const totalShots = preview.totalShots ?? 0;
    if (totalShots > 0) {
      let shotsLabel: string;
      if (lineShots > 0 && gunShots > 0) {
        shotsLabel = `${lineShots} melee ${gunShots} art`;
      } else {
        shotsLabel = `${totalShots} shots`;
      }
      drawBottomLabel(ctx, shotsLabel, '#fff', x, y, cellSize);
    }
    const bonuses = preview.bonuses ?? [];
    if (bonuses.length > 0) {
      const bonusStr = bonuses.map(b => `\u2605${COMPACT_BONUS[b] ?? b}`).join(' ');
      drawTopLabel(ctx, bonusStr, COLORS.textGold, x, y, cellSize);
    }
  }
}

function drawMovePreviewIcon(ctx: CanvasRenderingContext2D, x: number, y: number, cellSize: number): void {
  // Small boot/arrow icon
  const cx = x + cellSize / 2;
  const cy = y + cellSize / 2;
  const s = cellSize * 0.12;
  const pulse = 0.7 + 0.3 * Math.sin(animTime * 3);

  ctx.save();
  ctx.globalAlpha = 0.5 * pulse;
  ctx.strokeStyle = '#76ff03';
  ctx.lineWidth = 2;
  // Arrow pointing up
  ctx.beginPath();
  ctx.moveTo(cx, cy - s);
  ctx.lineTo(cx + s * 0.7, cy + s * 0.3);
  ctx.moveTo(cx, cy - s);
  ctx.lineTo(cx - s * 0.7, cy + s * 0.3);
  ctx.moveTo(cx, cy - s);
  ctx.lineTo(cx, cy + s);
  ctx.stroke();
  ctx.restore();
}

let groundBuffer: HTMLCanvasElement | null = null;
let projectedGround: HTMLCanvasElement | null = null;
let groundCacheKey = '';

/** Cache static terrain at device resolution; draw animated overlays directly on screen. */
function renderGround(rc: RenderContext, state: GameState, moves: Position[], attacks: Position[], flipped: boolean, control: Position[] = [], pinned: Position[] = []): void {
  const dpr = rc.canvas.width / rc.width;
  const key = JSON.stringify([rc.canvas.width, rc.canvas.height, rc.cellSize, rc.gridOffsetX, rc.gridOffsetY,
    rc.reserveHeight, rc.groundScale, flipped, artRevision, state.grid.map(row => row.map(sq => sq.terrain))]);
  groundBuffer ??= document.createElement('canvas');
  projectedGround ??= document.createElement('canvas');
  if (key !== groundCacheKey) {
    const pad = Math.ceil(Math.max(rc.cellSize * 0.2, rc.reserveHeight / rc.groundScale)), width = rc.cellSize * GRID_COLS + pad * 2, height = rc.cellSize * GRID_ROWS + pad * 2;
    groundBuffer.width = Math.ceil(width * dpr); groundBuffer.height = Math.ceil(height * dpr);
    const ctx = groundBuffer.getContext('2d')!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
    renderGrid({ ...rc, ctx, gridOffsetX: pad }, state, pad, flipped);
    projectedGround.width = rc.canvas.width; projectedGround.height = rc.canvas.height;
    const projected = projectedGround.getContext('2d')!;
    projected.setTransform(dpr, 0, 0, dpr, 0, 0);
    projected.imageSmoothingEnabled = true; projected.imageSmoothingQuality = 'high';
    // Each slice is one physical screen pixel tall, even on a 3× phone display.
    const step = 1 / (dpr * rc.groundScale);
    for (let line = 0; line < height; line += step) {
      const strip = Math.min(step, height - line);
      const depth = (line + strip / 2 - pad) / rc.cellSize;
      const left = boardToScreen(rc, -pad / rc.cellSize, depth);
      const right = boardToScreen(rc, GRID_COLS + pad / rc.cellSize, depth);
      projected.drawImage(groundBuffer, 0, line * dpr, width * dpr, strip * dpr,
        left.x, left.y - strip * rc.groundScale / 2, right.x - left.x, strip * rc.groundScale + 0.25 / dpr);
    }
    groundCacheKey = key;
  }
  rc.ctx.save(); rc.ctx.beginPath();
  const reserveDepth = rc.reserveHeight / (rc.cellSize * rc.groundScale);
  [[0, -reserveDepth], [GRID_COLS, -reserveDepth], [GRID_COLS, GRID_ROWS + reserveDepth], [0, GRID_ROWS + reserveDepth]]
    .map(([x, y]) => boardToScreen(rc, x!, y!))
    .forEach((p, i) => i ? rc.ctx.lineTo(p.x, p.y) : rc.ctx.moveTo(p.x, p.y));
  rc.ctx.closePath();
  rc.ctx.shadowColor = '#0009'; rc.ctx.shadowBlur = 22; rc.ctx.shadowOffsetY = 8;
  rc.ctx.save(); rc.ctx.translate(0, 6);
  rc.ctx.fillStyle = '#302a1e'; rc.ctx.fill();
  rc.ctx.strokeStyle = '#171b15'; rc.ctx.lineWidth = 7; rc.ctx.stroke(); rc.ctx.restore();
  rc.ctx.fillStyle = '#17221a'; rc.ctx.fill();
  rc.ctx.shadowBlur = 0; rc.ctx.shadowOffsetY = 0;
  rc.ctx.clip(); rc.ctx.drawImage(projectedGround, 0, 0, rc.width, rc.height);
  rc.ctx.strokeStyle = '#d0b783b0'; rc.ctx.lineWidth = 3; rc.ctx.stroke(); rc.ctx.restore();
  for (const pos of control) {
    const x = flipped ? 2 - pos.col : pos.col, y = flipped ? pos.row : 3 - pos.row;
    const corners = [[x, y], [x + 1, y], [x + 1, y + 1], [x, y + 1]].map(([x, y]) => boardToScreen(rc, x!, y!));
    const ctx = rc.ctx, xs = corners.map(p => p.x), ys = corners.map(p => p.y);
    const left = Math.min(...xs), right = Math.max(...xs), top = Math.min(...ys), bottom = Math.max(...ys);
    const pin = pinned.some(p => p.col === pos.col && p.row === pos.row), line = Math.max(1.5, rc.cellSize * 0.02);
    ctx.save(); ctx.beginPath();
    corners.forEach((p, i) => i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)); ctx.closePath();
    ctx.fillStyle = COLORS.enemyControl; ctx.fill(); ctx.clip();
    if (pin) {
      // Stroked inside the clip, so only the inner half shows and the outline stays on this tile.
      ctx.save(); ctx.strokeStyle = COLORS.pinnedOutline; ctx.lineWidth = line * 4; ctx.setLineDash([10, 7]);
      ctx.stroke(); ctx.restore();
    }
    ctx.strokeStyle = pin ? COLORS.pinnedHatch : COLORS.enemyControlHatch; ctx.lineWidth = pin ? line * 1.6 : line;
    ctx.beginPath();
    const gap = rc.cellSize * 0.14;
    for (let d = left - (bottom - top); d < right; d += gap) { ctx.moveTo(d, bottom); ctx.lineTo(d + bottom - top, top); }
    ctx.stroke(); ctx.restore();
  }
  for (const [positions, attack] of [[moves, false], [attacks, true]] as const) {
    for (const pos of positions) {
      const x = flipped ? 2 - pos.col : pos.col, y = flipped ? pos.row : 3 - pos.row;
      const corners = [[x, y], [x + 1, y], [x + 1, y + 1], [x, y + 1]].map(([x, y]) => boardToScreen(rc, x!, y!));
      const ctx = rc.ctx;
      ctx.save(); ctx.beginPath();
      corners.forEach((p, i) => i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)); ctx.closePath();
      ctx.fillStyle = attack ? COLORS.validAttack : COLORS.validMove; ctx.fill();
      ctx.strokeStyle = attack ? COLORS.validAttackStroke : COLORS.validMoveStroke;
      ctx.lineWidth = 2; ctx.globalAlpha = 0.55 + Math.sin(animTime * 3) * 0.15; ctx.stroke(); ctx.restore();
      if (!attack) {
        const center = boardToScreen(rc, x + 0.5, y + 0.5);
        drawMovePreviewIcon(ctx, center.x - rc.cellSize / 2, center.y - rc.cellSize / 2, rc.cellSize);
      }
    }
  }
}

function renderGrid(rc: RenderContext, state: GameState, gridTop: number, flipped: boolean): void {
  const { ctx, cellSize, gridOffsetX } = rc;
  const gridWidth = cellSize * GRID_COLS;
  const gridHeight = cellSize * GRID_ROWS;
  const reserveDepth = rc.reserveHeight / rc.groundScale;
  // One continuous texture shares the same scale and projection across field and reserves.
  drawTerrain(ctx, gridOffsetX, gridTop - reserveDepth, gridWidth, gridHeight + reserveDepth * 2);
  const daylight = ctx.createLinearGradient(gridOffsetX, gridTop, gridOffsetX + gridWidth, gridTop + gridHeight);
  daylight.addColorStop(0, '#e6dba32e'); daylight.addColorStop(0.48, '#7d966515'); daylight.addColorStop(1, '#173c3238');
  ctx.fillStyle = daylight; ctx.fillRect(gridOffsetX, gridTop, gridWidth, gridHeight);
  // Reserve areas read as shaded staging grounds around the active field.
  ctx.fillStyle = '#172b284a';
  ctx.fillRect(gridOffsetX, gridTop - reserveDepth, gridWidth, reserveDepth);
  ctx.fillRect(gridOffsetX, gridTop + gridHeight, gridWidth, reserveDepth);

  for (let r = 0; r < GRID_ROWS; r++) {
    for (let c = 0; c < GRID_COLS; c++) {
      const displayRow = flipped ? GRID_ROWS - 1 - r : r;
      const displayCol = flipped ? GRID_COLS - 1 - c : c;

      const x = gridOffsetX + displayCol * cellSize;
      const y = gridTop + (GRID_ROWS - 1 - displayRow) * cellSize;
      const terrain = state.grid[r]![c]!.terrain;
      // Broad variations break up the grass texture without suggesting new terrain rules.
      const meadow = ctx.createRadialGradient(x + cellSize * 0.3, y + cellSize * 0.22, 0,
        x + cellSize * 0.45, y + cellSize * 0.4, cellSize * 0.72);
      meadow.addColorStop(0, (r + c) % 2 ? '#c4bc7930' : '#42684730');
      meadow.addColorStop(1, '#64805600');
      ctx.fillStyle = meadow; ctx.fillRect(x, y, cellSize, cellSize);
      // Stable, sparse ground detail: leave the central formation area uncluttered.
      for (let detail = 0; detail < 48; detail++) {
        const seed = detail + r * 53 + c * 97;
        const px = ((seed * 73) % 997) / 997, py = ((seed * 137) % 991) / 991;
        if (px > 0.24 && px < 0.76 && py > 0.3 && py < 0.7) continue;
        const gx = x + (0.04 + px * 0.92) * cellSize, gy = y + (0.04 + py * 0.92) * cellSize;
        const size = cellSize * 0.008;
        ctx.strokeStyle = detail % 3 ? '#485d3760' : '#c7bc7b65'; ctx.lineWidth = Math.max(0.6, cellSize * 0.002);
        ctx.beginPath(); ctx.moveTo(gx - size, gy); ctx.lineTo(gx - size * 1.5, gy - size * 2);
        ctx.moveTo(gx, gy); ctx.lineTo(gx + size * 0.4, gy - size * 3); ctx.stroke();
        if (detail % 11 === 0) {
          ctx.fillStyle = '#d3c69b80'; ctx.beginPath(); ctx.ellipse(gx + size * 2, gy, size * 1.2, size * 0.65, 0.4, 0, Math.PI * 2); ctx.fill();
        }
      }
      if (terrain === 'woods') {
        const shade = ctx.createRadialGradient(x + cellSize / 2, y + cellSize / 2, 0, x + cellSize / 2, y + cellSize / 2, cellSize * 0.65);
        shade.addColorStop(0, '#334f3230'); shade.addColorStop(1, '#334f3200');
        ctx.fillStyle = shade; ctx.fillRect(x + 1, y + 1, cellSize - 2, cellSize - 2);
        // Irregular groves share a canopy and leave the formation's middle unobstructed.
        const trees = [[0.12, 0.21], [0.22, 0.27], [0.08, 0.36], [0.16, 0.43], [0.09, 0.65], [0.19, 0.76],
          [0.83, 0.24], [0.93, 0.34], [0.84, 0.43], [0.94, 0.57], [0.85, 0.68], [0.92, 0.8]];
        for (const [tree, position] of trees.entries()) {
          const tx = x + cellSize * position[0]!, ty = y + cellSize * position[1]!;
          const radius = cellSize * (0.045 + (tree % 3) * 0.009);
          ctx.fillStyle = '#172b2355'; ctx.beginPath(); ctx.ellipse(tx + radius, ty + radius, radius * 1.4, radius * 0.6, 0, 0, Math.PI * 2); ctx.fill();
          ctx.fillStyle = '#5d4c37'; ctx.fillRect(tx - 1, ty, 3, radius * 1.4);
          // Low undergrowth makes each grove feel rooted in the ground.
          ctx.fillStyle = '#3b573640'; ctx.beginPath();
          ctx.ellipse(tx, ty + radius * 0.6, radius * 1.65, radius, -0.3, 0, Math.PI * 2); ctx.fill();
          const crown = ctx.createRadialGradient(tx - radius * 0.35, ty - radius * 0.6, 1, tx, ty, radius * 1.35);
          crown.addColorStop(0, '#a4a471'); crown.addColorStop(0.45, '#617951'); crown.addColorStop(1, '#253f32');
          ctx.fillStyle = crown;
          for (let lobe = 0; lobe < 5; lobe++) {
            const angle = lobe * Math.PI * 0.4;
            ctx.beginPath(); ctx.arc(tx + Math.cos(angle) * radius * 0.45, ty + Math.sin(angle) * radius * 0.5, radius * 0.85, 0, Math.PI * 2); ctx.fill();
          }
          for (let leaf = 0; leaf < 17; leaf++) {
            const angle = leaf * 2.4, spread = radius * (0.35 + (leaf % 4) * 0.21);
            ctx.fillStyle = ['#50613f99', '#79815966', '#3c563970', '#89906466'][leaf % 4]!;
            ctx.beginPath(); ctx.arc(tx + Math.cos(angle) * spread, ty + Math.sin(angle) * spread * 0.8,
              radius * (0.16 + (leaf % 3) * 0.07), 0, Math.PI * 2); ctx.fill();
          }
        }
      } else if (terrain === 'farmhouse') {
        // One farmhouse at troop scale: its door is about a figure tall. It stands at the back of the
        // square so the garrison forms up in its yard, in front of it.
        ctx.save(); ctx.translate(x, y); ctx.scale(cellSize, cellSize); ctx.translate(0, 0.07);
        const yard = ctx.createRadialGradient(0.5, 0.42, 0.02, 0.5, 0.45, 0.42);
        yard.addColorStop(0, '#9a845a40'); yard.addColorStop(1, '#9a845a00');
        ctx.fillStyle = yard; ctx.fillRect(0, 0, 1, 1);
        // Low dry-stone wall around the yard, open toward both armies.
        ctx.strokeStyle = '#8f8a7499'; ctx.lineWidth = 0.018; ctx.lineCap = 'round';
        ctx.beginPath(); ctx.moveTo(0.18, 0.62); ctx.lineTo(0.16, 0.3); ctx.lineTo(0.27, 0.2);
        ctx.moveTo(0.73, 0.2); ctx.lineTo(0.84, 0.3); ctx.lineTo(0.82, 0.62); ctx.stroke();
        const left = 0.3, top = 0.2, w = 0.4, h = 0.15;
        ctx.fillStyle = '#1b1a1450'; ctx.fillRect(left + 0.03, top + 0.03, w, h);
        // Whitewashed walls with a door and shuttered windows.
        ctx.fillStyle = '#ddd0ac'; ctx.fillRect(left, top, w, h);
        ctx.fillStyle = '#b9a984'; ctx.fillRect(left, top + h - 0.02, w, 0.02);
        ctx.fillStyle = '#4a3726'; ctx.fillRect(left + w * 0.44, top + h * 0.35, w * 0.12, h * 0.65);
        for (const wx of [0.12, 0.72]) {
          ctx.fillStyle = '#5b6e78'; ctx.fillRect(left + w * wx, top + h * 0.3, w * 0.13, h * 0.32);
          ctx.fillStyle = '#6a4a2e'; ctx.fillRect(left + w * wx - 0.012, top + h * 0.3, 0.012, h * 0.32);
          ctx.fillRect(left + w * (wx + 0.13), top + h * 0.3, 0.012, h * 0.32);
        }
        // Tiled roof and chimney.
        const roof = ctx.createLinearGradient(0, top - 0.12, 0, top);
        roof.addColorStop(0, '#a5503a'); roof.addColorStop(1, '#7a3526');
        ctx.fillStyle = '#5a5248'; ctx.fillRect(left + w * 0.72, top - 0.13, 0.035, 0.08);
        ctx.fillStyle = roof; ctx.beginPath();
        ctx.moveTo(left - 0.025, top + 0.005); ctx.lineTo(left + 0.05, top - 0.1); ctx.lineTo(left + w - 0.05, top - 0.1); ctx.lineTo(left + w + 0.025, top + 0.005);
        ctx.closePath(); ctx.fill();
        ctx.strokeStyle = '#4a221855'; ctx.lineWidth = 0.004;
        for (let row = 1; row < 4; row++) {
          const ry = top - 0.1 + row * 0.026;
          ctx.beginPath(); ctx.moveTo(left + 0.05 - row * 0.019, ry); ctx.lineTo(left + w - 0.05 + row * 0.019, ry); ctx.stroke();
        }
        ctx.restore();
      } else if (terrain === 'hill') {
        ctx.save(); ctx.translate(x, y); ctx.scale(cellSize, cellSize);
        // Feathered relief sits over the continuous grass, without a cut-out silhouette
        // or a second texture crop that makes the hill look like a separate object.
        ctx.translate(0.5, 0.53); ctx.rotate(-0.18); ctx.scale(1, 0.72);
        const slope = ctx.createRadialGradient(0.08, 0.1, 0.02, 0.04, 0.06, 0.45);
        slope.addColorStop(0, '#34462a65');
        slope.addColorStop(0.5, '#495b3538'); slope.addColorStop(1, '#495b3500');
        ctx.fillStyle = slope; ctx.fillRect(-0.5, -0.5, 1, 1);
        const crest = ctx.createRadialGradient(-0.1, -0.13, 0.025, -0.07, -0.09, 0.35);
        crest.addColorStop(0, '#dfd39a78'); crest.addColorStop(0.45, '#c7c08048');
        crest.addColorStop(1, '#c7c08000');
        ctx.fillStyle = crest; ctx.fillRect(-0.5, -0.5, 1, 1);
        ctx.restore();
      }

      // Grid lines
      ctx.strokeStyle = '#263d3066';
      ctx.lineWidth = 1;
      ctx.setLineDash([2, 7]);
      ctx.strokeRect(x + 0.5, y + 0.5, cellSize - 1, cellSize - 1);
      ctx.setLineDash([]);
      ctx.strokeStyle = '#e0ce9555'; ctx.lineWidth = 1;
      const mark = cellSize * 0.035;
      ctx.beginPath(); ctx.moveTo(x + 3, y + mark); ctx.lineTo(x + 3, y + 3); ctx.lineTo(x + mark, y + 3); ctx.stroke();

    }
  }

  ctx.strokeStyle = '#27382be0'; ctx.lineWidth = 5;
  ctx.strokeRect(gridOffsetX, gridTop, gridWidth, gridHeight);
  ctx.strokeStyle = '#d1ba7c99'; ctx.lineWidth = 1;
  ctx.strokeRect(gridOffsetX + 2, gridTop + 2, gridWidth - 4, gridHeight - 4);
  for (const edgeX of [gridOffsetX + 4, gridOffsetX + gridWidth - 4]) {
    for (const edgeY of [gridTop + 4, gridTop + gridHeight - 4]) {
      ctx.fillStyle = '#e0c58a'; ctx.beginPath(); ctx.arc(edgeX, edgeY, 2, 0, Math.PI * 2); ctx.fill();
    }
  }
}

function renderCellLabels(rc: RenderContext, state: GameState, flipped: boolean): void {
  const { ctx } = rc;
  ctx.save();
  for (const square of state.grid.flat()) {
    const x = flipped ? 2 - square.position.col : square.position.col;
    const y = flipped ? square.position.row : 3 - square.position.row;
    const left = boardToScreen(rc, x, y), right = boardToScreen(rc, x + 1, y);
    ctx.font = monoFont(8); ctx.textAlign = 'left'; ctx.textBaseline = 'top';
    ctx.fillStyle = '#14231e99'; roundRect(ctx, left.x + 4, left.y + 4, 22, 15, 3); ctx.fill();
    ctx.fillStyle = '#e3dfbd'; ctx.fillText(coordinate(square.position), left.x + 8, left.y + 7);
    if (square.terrain === 'woods' || square.terrain === 'hill' || square.terrain === 'farmhouse') {
      const label = square.terrain === 'woods' ? `WOODS −${WOODS_COVER}` : square.terrain === 'hill' ? `HILL +${HILL_GUN_POWER}` : `FARMHOUSE −${FARMHOUSE_COVER}`;
      ctx.font = monoFont(Math.max(7, Math.min(9, rc.cellSize / 12)), 'bold'); ctx.textAlign = 'right';
      const w = ctx.measureText(label).width;
      ctx.fillStyle = '#17251ecc'; ctx.fillRect(right.x - w - 8, right.y + 3, w + 5, 13);
      ctx.fillStyle = '#f0e3b7'; ctx.fillText(label, right.x - 5, right.y + 5);
    }
    // A Dig In card's cover lasts through the enemy's turn; woods and farmhouses already give as much.
    const dug = state.cards?.dugIn;
    if (dug && dug.at.col === square.position.col && dug.at.row === square.position.row && square.units.some(u => u.owner === dug.player)
        && square.terrain !== 'woods' && square.terrain !== 'farmhouse') {
      const label = `DUG IN −${WOODS_COVER}`, top = right.y + (square.terrain === 'hill' ? 19 : 3);
      ctx.font = monoFont(Math.max(7, Math.min(9, rc.cellSize / 12)), 'bold'); ctx.textAlign = 'right';
      const w = ctx.measureText(label).width;
      ctx.fillStyle = dug.player === 1 ? '#1d3550e6' : '#4a1f1ce6'; ctx.fillRect(right.x - w - 8, top, w + 5, 13);
      ctx.fillStyle = '#f0e3b7'; ctx.fillText(label, right.x - 5, top + 2);
    }
  }
  ctx.restore();
}

// --- Unit rendering in grid ---

/** Upright cloth standards with folds, a slender pole, and a ground shadow. */
function renderFlags(rc: RenderContext, gridTop: number, flipped: boolean): void {
  const { ctx, cellSize } = rc;
  ctx.save();
  for (const owner of [1, 2] as const) {
    const pos = gridCellScreen(rc, { col: 1, row: owner === 1 ? 0 : 3 }, gridTop, flipped);
    ctx.save();
    ctx.translate(Math.round(pos.x + cellSize * 0.43), Math.round(pos.y + 4));
    const scale = Math.min(1.3, Math.max(0.85, cellSize / 95));
    ctx.scale(scale, scale);
    // The pole reaches the ground; a cast shadow anchors it among the troops.
    ctx.save(); ctx.translate(0, 46); ctx.transform(1, 0, -0.62, 0.26, 0, 0);
    ctx.fillStyle = '#17201840'; ctx.filter = 'blur(0.8px)';
    ctx.fillRect(-1, -42, 3, 42); ctx.beginPath(); ctx.moveTo(3, -39); ctx.lineTo(31, -39);
    ctx.lineTo(31, -19); ctx.lineTo(3, -20); ctx.closePath(); ctx.fill(); ctx.restore();
    const pole = ctx.createLinearGradient(-1, 0, 1.5, 0);
    pole.addColorStop(0, '#58432c'); pole.addColorStop(0.45, '#d0b982'); pole.addColorStop(1, '#746040');
    ctx.fillStyle = pole; ctx.fillRect(-1, 3, 2.5, 43);
    // A shaped fly edge and continuous lighting read as folded cloth, not a flat icon.
    ctx.beginPath(); ctx.moveTo(2, 7);
    ctx.bezierCurveTo(11, 3, 20, 12, 31, 7);
    ctx.bezierCurveTo(29, 13, 30, 21, 31, 27);
    ctx.bezierCurveTo(21, 32, 12, 22, 2, 26); ctx.closePath();
    const cloth = ctx.createLinearGradient(2, 0, 31, 2);
    const shades = owner === 1 ? ['#36658a', '#6ba8ca', '#2c618a', '#204869', '#528bb0']
      : ['#8d3832', '#d78367', '#a44439', '#702d2b', '#b85f4c'];
    shades.forEach((color, i) => cloth.addColorStop(i / 4, color));
    ctx.fillStyle = cloth; ctx.fill();
    ctx.strokeStyle = '#ead7a37a'; ctx.lineWidth = 0.65; ctx.stroke();
    ctx.save(); ctx.clip();
    ctx.strokeStyle = '#ecd59d99'; ctx.lineWidth = 0.7;
    ctx.beginPath(); ctx.moveTo(3, 24);
    ctx.bezierCurveTo(13, 20, 22, 30, 30, 25); ctx.stroke();
    // Small embroidered diamond and branches remain legible without blocky symbols.
    ctx.fillStyle = '#ead7a0'; ctx.beginPath();
    ctx.moveTo(12, 10); ctx.lineTo(15, 16); ctx.lineTo(12, 22); ctx.lineTo(9, 16); ctx.closePath(); ctx.fill();
    ctx.strokeStyle = '#e5cb8c'; ctx.lineWidth = 0.55;
    for (const side of [-1, 1]) {
      ctx.beginPath(); ctx.moveTo(12 + side * 2, 22);
      ctx.quadraticCurveTo(12 + side * 8, 18, 12 + side * 5, 12); ctx.stroke();
    }
    ctx.restore();
    ctx.fillStyle = '#d9bd77'; ctx.beginPath(); ctx.moveTo(0.2, -2);
    ctx.lineTo(2.2, 2); ctx.lineTo(0.2, 5); ctx.lineTo(-1.8, 2); ctx.closePath(); ctx.fill();
    ctx.restore();
  }
  ctx.restore();
}

function renderTroops(rc: RenderContext, poses: TroopPose[], gridTop: number, selectedUnitIds: string[], flipped: boolean, preview?: SquarePreview, frontId?: string, candidates: string[] = [], feint?: string): void {
  const { ctx, cellSize, gridOffsetX } = rc;
  for (const pose of [...poses].sort((a, b) => a.y - b.y)) {
    const unit = pose.unit;
    const { x: cx, y: cy } = boardToScreen(rc, pose.x, pose.y);
    const size = pose.size * cellSize * rc.unitScale;
    const selected = selectedUnitIds.includes(unit.id);
    // A Feint card leaves a regiment that has fired free to move.
    const spent = !unit.advance && ((unit.hasAttacked && !(unit.id === feint && !unit.hasMoved)) || (unit.hasMoved && (!isFast(unit) || unit.movedSquares !== 1)));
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
    const hpY = Math.min(gridTop + cellSize * GRID_ROWS * rc.groundScale - 7, cy + size * 0.43);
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
function renderFiringPreview(rc: RenderContext, poses: TroopPose[], preview: SquarePreview, target: Position, flipped: boolean): void {
  const { ctx, cellSize } = rc;
  const to = boardToScreen(rc, (flipped ? 2 - target.col : target.col) + 0.5, (flipped ? target.row : 3 - target.row) + 0.5);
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
function renderRetreatPreview(rc: RenderContext, poses: TroopPose[], preview: SquarePreview, flipped: boolean): void {
  const { ctx, cellSize } = rc;
  ctx.save();
  const labeled = new Set<string>();
  for (const retreat of preview.retreatMoves ?? []) {
    const pose = poses.find(p => p.unit.id === retreat.unitId);
    if (!pose) continue;
    const from = boardToScreen(rc, pose.x, pose.y);
    const ghost = preview.retreatGhosts?.find(g => g.unit.id === retreat.unitId);
    const slot = ghost ? regimentLayout(ghost.formationSize)[ghost.slotIndex]! : { x: 0.5, y: 0.52, size: 0.46 };
    const to = boardToScreen(rc, (flipped ? 2 - retreat.to.col : retreat.to.col) + slot.x,
      (flipped ? retreat.to.row : 3 - retreat.to.row) + slot.y);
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
    const label = boardToScreen(rc, (flipped ? 2 - retreat.to.col : retreat.to.col) + 0.5, (flipped ? retreat.to.row : 3 - retreat.to.row) + 0.9);
    const text = `FALL BACK ${destination}`, w = ctx.measureText(text).width + 10;
    ctx.fillStyle = '#142b27ed'; ctx.fillRect(label.x - w / 2, label.y - 8, w, 15);
    ctx.fillStyle = '#cbfff1'; ctx.fillText(text, label.x, label.y);
  }
  ctx.restore();
}

// --- Attack Result Panel ---

function gridCellScreen(
  rc: RenderContext,
  pos: Position,
  gridTop: number,
  flipped: boolean
): { x: number; y: number } {
  const displayCol = flipped ? GRID_COLS - 1 - pos.col : pos.col;
  const displayRow = flipped ? GRID_ROWS - 1 - pos.row : pos.row;
  return boardToScreen(rc, displayCol, GRID_ROWS - 1 - displayRow);
}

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

/** Gunfire comes from participating regiments, never every unit in the source square. */
function renderBattleEffects(rc: RenderContext, animation: BattleAnimation, t: number, gridTop: number, flipped: boolean, poses: TroopPose[]): void {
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
      const slot = figureSlot(figure, pose.unit.square), facing = figureFacing(figure, pose.facing, pose.unit.square);
      const facesRight = facing === 'east', vertical = facing === 'north' || facing === 'south';
      const x = center.x + slot[0] * pose.size * cellSize * rc.unitScale;
      const y = center.y + slot[1] * pose.size * cellSize * rc.unitScale;
      const dx = tx - x, dy = ty - y, length = Math.hypot(dx, dy) || 1;
      const muzzleScale = pose.size * cellSize * rc.unitScale * 0.55;
      const north = facing === 'north', gun = pose.unit.type === 'artillery';
      const muzzleX = x + muzzleScale * (vertical ? (gun ? -0.075 : north ? -0.1 : 0) : (facesRight ? 0.34 : -0.34));
      const muzzleY = y + muzzleScale * (vertical ? (gun ? north ? -0.18 : 0.055 : north ? -0.4 : -0.19) : gun ? -0.1 : -0.18);
      const shotAt = volleyTime(index, figure, pose.unit.type);
      // Musket balls cross the field in about 100 ms at normal playback speed.
      const travelTime = pose.unit.type === 'infantry' ? MUSKET_FLIGHT : IMPACT_TIME - shotAt;
      const firing = (t - shotAt) / travelTime;
      if (pose.unit.type === 'cavalry') {
        if (t > 0.25 && t < 0.55) {
          ctx.strokeStyle = '#fff2bc'; ctx.lineWidth = 2;
          ctx.beginPath(); ctx.moveTo(x - 5, y - 12); ctx.lineTo(x + 7, y + 2); ctx.stroke();
        }
        continue;
      }
      const cannon = pose.unit.type === 'artillery';
      if (t >= shotAt && t < shotAt + 0.035) {
        const fade = 1 - (t - shotAt) / 0.035;
        ctx.save(); ctx.globalAlpha *= fade;
        drawSoftParticle(ctx, 'flash', muzzleX, muzzleY, (cannon ? 17 : 9) * effectScale);
        ctx.translate(muzzleX, muzzleY); ctx.rotate(Math.atan2(dy, dx));
        ctx.fillStyle = '#fff1b1'; ctx.beginPath();
        ctx.moveTo(-2, -2 * effectScale); ctx.lineTo((cannon ? 16 : 9) * effectScale, 0);
        ctx.lineTo(-2, 2 * effectScale); ctx.closePath(); ctx.fill(); ctx.restore();
      }
      renderPowderSmoke(ctx, muzzleX + origin.x - center.x, muzzleY + origin.y - center.y, (t - shotAt) / (0.98 - shotAt), effectScale, cannon);
      // Each ball has its own fixed landing point, shared by its trajectory and impact.
      const landX = tx + (cannon ? ((figure + index) % 5 - 2) * cellSize * 0.035 : 0);
      const landY = ty + (cannon ? (figure % 3 - 1) * cellSize * 0.035 : 0);
      if (cannon) renderCannonImpact(ctx, landX, landY, (t - IMPACT_TIME) / (1 - IMPACT_TIME), effectScale);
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
  }
  ctx.restore();
}

// --- Buttons ---

/** The bars above and below the battlefield: as wide as the board, but never too narrow for their labels
 *  (landscape phones shrink the board well below the canvas width). */
function barSpan(rc: RenderContext, margin: number) {
  const width = Math.min(rc.width - margin * 2, Math.max(rc.cellSize * GRID_COLS, 320));
  return { x: Math.max(margin, Math.round(rc.gridOffsetX + (rc.cellSize * GRID_COLS - width) / 2)), width };
}

export function battleButtons(rc: RenderContext) {
  const { x, width } = barSpan(rc, 12);
  const y = rc.height - rc.buttonBarHeight + 5;
  const quickWidth = rc.mobile && rc.deployment ? Math.min(140, (width - 96) * 0.6) : 0;
  const undoWidth = rc.mobile && !rc.deployment ? 44 : 0;
  const endWidth = width - 88 - (quickWidth ? quickWidth + 8 : 0) - (undoWidth ? undoWidth + 8 : 0);
  return { x, y, endWidth, undoX: x + endWidth + 8, undoWidth, quickX: x + endWidth + 8, quickWidth, retreatX: x + width - 80, height: rc.buttonBarHeight - 10 };
}

/** The strip above the battlefield: the top status bar and the enemy's reserve. */
export function upperStrip(rc: RenderContext) {
  const x = Math.max(8, rc.gridOffsetX);
  return { x, y: 0, width: Math.min(rc.width - 16, rc.cellSize * GRID_COLS), height: rc.gridOffsetY + rc.reserveHeight };
}

function renderButtons(rc: RenderContext, state: GameState, locked: string | null = null, endTurnReady = false): void {
  const { ctx } = rc;
  const buttons = battleButtons(rc);
  ctx.save();
  const primary = !locked && state.phase === 'playing' ? primaryAction : null;
  if (primary) renderPrimaryButton(rc, primary, buttons);
  else {
    if (locked || (state.phase === 'deployment' && !canReadyDeployment(state))) ctx.globalAlpha = 0.55;
    const brass = ctx.createLinearGradient(0, buttons.y, 0, buttons.y + buttons.height);
    brass.addColorStop(0, '#ead6a1'); brass.addColorStop(1, '#b49a62');
    ctx.fillStyle = brass; ctx.fillRect(buttons.x, buttons.y, buttons.endWidth, buttons.height);
    ctx.fillStyle = '#e7d2a3'; ctx.fillRect(buttons.x, buttons.y, buttons.endWidth, 2);
    ctx.fillStyle = '#796746'; ctx.fillRect(buttons.x, buttons.y + buttons.height - 3, buttons.endWidth, 3);
    const ready = endTurnReady && !locked && state.phase === 'playing';
    if (ready) {
      // Every order is given: the end-turn button glows to draw the eye.
      ctx.save();
      ctx.globalAlpha = 0.18 + 0.22 * (0.5 + 0.5 * Math.sin(animTime * 4));
      ctx.fillStyle = '#fff6d8'; ctx.fillRect(buttons.x, buttons.y, buttons.endWidth, buttons.height);
      ctx.globalAlpha = 0.6 + 0.4 * Math.sin(animTime * 4);
      ctx.strokeStyle = '#ffe9a8'; ctx.lineWidth = 2; ctx.strokeRect(buttons.x - 1, buttons.y - 1, buttons.endWidth + 2, buttons.height + 2);
      ctx.restore();
    }
    ctx.fillStyle = '#19231c'; ctx.font = monoFont(13, 'bold'); ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    const readyLabel = 'ORDERS GIVEN · END TURN  →';
    const label = locked ?? (state.phase === 'deployment' ? 'READY  →'
      : ready && ctx.measureText(readyLabel).width + 24 <= buttons.endWidth ? readyLabel : 'END TURN  →');
    // The max widths squeeze a label slightly on the narrowest phones instead of letting it run past its button.
    ctx.fillText(label, buttons.x + buttons.endWidth / 2, buttons.y + buttons.height / 2, buttons.endWidth - 12);
  }
  ctx.globalAlpha = locked ? 0.55 : 1;
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  if (buttons.quickWidth) {
    ctx.fillStyle = '#304437'; ctx.fillRect(buttons.quickX, buttons.y, buttons.quickWidth, buttons.height);
    ctx.strokeStyle = '#b7bf8e80'; ctx.lineWidth = 1;
    ctx.strokeRect(buttons.quickX + 0.5, buttons.y + 0.5, buttons.quickWidth - 1, buttons.height - 1);
    ctx.fillStyle = '#e9dfc6'; ctx.font = monoFont(11);
    ctx.fillText('QUICK FORMATION', buttons.quickX + buttons.quickWidth / 2, buttons.y + buttons.height / 2, buttons.quickWidth - 10);
  }
  ctx.fillStyle = '#1b261f'; ctx.fillRect(buttons.retreatX, buttons.y, 80, buttons.height);
  ctx.strokeStyle = '#7e80604d'; ctx.lineWidth = 1; ctx.strokeRect(buttons.retreatX + 0.5, buttons.y + 0.5, 79, buttons.height - 1);
  ctx.fillStyle = '#adad96'; ctx.font = monoFont(11);
  ctx.fillText(state.phase === 'deployment' ? 'RESET' : coachFocus?.exitLabel ? 'EXIT' : 'CONCEDE', buttons.retreatX + 40, buttons.y + buttons.height / 2, 70);
  ctx.restore();
}

/** The main button while an order is lined up: battle-red when it will fire, dimmed while attackers are still missing. */
function renderPrimaryButton(rc: RenderContext, action: PrimaryAction, buttons: ReturnType<typeof battleButtons>): void {
  const { ctx } = rc;
  const { x, y, endWidth: w, height: h } = buttons;
  ctx.save();
  if (!action.ready) ctx.globalAlpha = 0.6;
  const fill = ctx.createLinearGradient(0, y, 0, y + h);
  fill.addColorStop(0, action.ready ? '#e2804f' : '#8a6a52'); fill.addColorStop(1, action.ready ? '#a8432a' : '#5d4637');
  ctx.fillStyle = fill; ctx.fillRect(x, y, w, h);
  ctx.fillStyle = '#ffd2a866'; ctx.fillRect(x, y, w, 2);
  ctx.fillStyle = '#5a2216'; ctx.fillRect(x, y + h - 3, w, 3);
  if (action.ready) {
    ctx.save();
    ctx.globalAlpha = 0.5 + 0.5 * Math.sin(animTime * 5);
    ctx.strokeStyle = '#ffd9a0'; ctx.lineWidth = 2; ctx.strokeRect(x - 1, y - 1, w + 2, h + 2);
    ctx.restore();
  }
  ctx.fillStyle = '#fff4e2'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.shadowColor = '#0008'; ctx.shadowBlur = 3;
  // Narrow landscape boards leave little room: prefer the full label, then the short one, shrinking before clipping.
  const fits = (text: string, size: number) => { ctx.font = monoFont(size, 'bold'); return ctx.measureText(text).width + 12 <= w; };
  const [text, size] = ([[action.label, 14], [action.label, 12], [action.short, 14], [action.short, 12], [action.short, 10]] as const)
    .find(([t, s]) => fits(t, s)) ?? [action.short, 9];
  ctx.font = monoFont(size, 'bold');
  ctx.beginPath(); ctx.rect(x, y, w, h); ctx.clip();
  ctx.fillText(text, x + w / 2, y + h / 2);
  ctx.restore();
}

// --- Handoff Screen ---

export function renderHandoff(rc: RenderContext, player: Player, message = 'Tap to continue'): void {
  const { ctx, width, height } = rc;

  drawRadialGradientBg(ctx, width, height);

  const pColor = playerColor(player);
  const pLight = playerColorLight(player);

  // Shield emblem
  const shieldSize = Math.min(120, width * 0.3);
  drawShieldEmblem(ctx, width / 2, height / 2 - 40, shieldSize, pColor, pLight);

  // Pulsing glow on shield
  const pulse = 0.5 + 0.5 * Math.sin(animTime * 2);
  ctx.save();
  ctx.globalAlpha = 0.15 + pulse * 0.1;
  ctx.shadowColor = pColor;
  ctx.shadowBlur = 30 + pulse * 20;
  ctx.fillStyle = pColor;
  ctx.beginPath();
  ctx.arc(width / 2, height / 2 - 40, shieldSize * 0.4, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  // Text
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = themeFont(28, 'bold');
  drawTextWithShadow(ctx, `Pass to ${player === 1 ? 'Blue' : 'Red'}`, width / 2, height / 2 + shieldSize * 0.5, COLORS.text, 'rgba(0,0,0,0.6)', 2);

  ctx.font = themeFont(16);
  ctx.fillStyle = COLORS.textMuted;
  ctx.fillText(message, width / 2, height / 2 + shieldSize * 0.5 + 36);
}

// --- Game Over Screen ---

/** The heading reads Defeat when the only local army lost; pass-and-play always celebrates the winner. */
export function renderGameOver(rc: RenderContext, winner: Player, reason = '', defeat = false): void {
  const { ctx, width, height } = rc;

  drawRadialGradientBg(ctx, width, height);

  const pColor = playerColor(winner);
  const pLight = playerColorLight(winner);

  // Background glow in winner's color
  const glowGrad = ctx.createRadialGradient(width / 2, height / 2, 0, width / 2, height / 2, height * 0.4);
  glowGrad.addColorStop(0, `${pColor}30`);
  glowGrad.addColorStop(1, 'transparent');
  ctx.fillStyle = glowGrad;
  ctx.fillRect(0, 0, width, height);

  // Laurel wreath
  const wreathR = Math.min(80, width * 0.2);
  drawLaurelWreath(ctx, width / 2, height / 2 - 10, wreathR, COLORS.textGold);

  // VICTORY text
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = themeFont(36, 'bold');
  drawTextWithShadow(ctx, defeat ? 'DEFEAT' : 'VICTORY', width / 2, height / 2 - 30, COLORS.textGold, 'rgba(0,0,0,0.7)', 3);
  // Second shadow for depth
  drawTextWithShadow(ctx, defeat ? 'DEFEAT' : 'VICTORY', width / 2, height / 2 - 30, COLORS.textGold, pColor + '40', 1);

  ctx.font = themeFont(22, 'bold');
  drawTextWithShadow(ctx, `${armyName(winner)} wins`, width / 2, height / 2 + 20, pLight, 'rgba(0,0,0,0.5)', 2);

  // Particle sparkle effect
  const particleCount = 12;
  for (let i = 0; i < particleCount; i++) {
    const seed = i * 137.5;
    const px = width / 2 + Math.sin(seed + animTime * 0.5) * wreathR * 1.2;
    const baseY = height / 2 + 60;
    const py = baseY - ((animTime * 30 + seed * 2) % 120);
    const alpha = Math.max(0, 1 - ((animTime * 30 + seed * 2) % 120) / 120);
    const sparkleSize = 1.5 + Math.sin(animTime * 5 + i) * 0.8;

    ctx.save();
    ctx.globalAlpha = alpha * 0.6;
    ctx.fillStyle = COLORS.textGold;
    ctx.beginPath();
    ctx.arc(px, py, sparkleSize, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  // Decorative line
  drawDecorativeLine(ctx, width * 0.2, height / 2 + 48, width * 0.6);

  ctx.fillStyle = COLORS.textMuted;
  ctx.textAlign = 'center';
  ctx.font = monoFont(12);
  ctx.fillText(reason, width / 2, height / 2 + 72, width - 32);
  ctx.fillText('Tap to continue', width / 2, height / 2 + 98);
}

// --- Scenario Select ---

/** Keep painted cards and their touch targets on the same responsive layout. */
function scenarioLayout(rc: RenderContext, count: number) {
  const wide = rc.width >= 900 && rc.height >= 600;
  if (wide) {
    const gap = 22, cardW = Math.min(300, (rc.width - 120 - gap * (count - 1)) / count);
    return { wide, heading: true, cardW, cardH: 252, gap, x: (rc.width - count * cardW - (count - 1) * gap) / 2,
      startY: Math.max(130, (rc.height - 252) / 2 + 10) };
  }
  const cardW = Math.min(440, rc.width - 36);
  if (rc.height < 420) {
    // Landscape phones leave little height: slim cards, shrinking (to a still legible 44px) and closing up until all
    // of them fit above the frame's bottom edge. The heading gives way only when even that is not enough.
    const bottom = 14, minH = 44, stack = (cardH: number, gap: number) => count * cardH + (count - 1) * gap;
    const heading = rc.height - bottom - 54 >= stack(minH, 4);
    const top = heading ? 54 : 16, room = rc.height - bottom - top;
    const gap = room >= stack(52, 8) ? 8 : room >= stack(minH, 6) ? 6 : 4;
    const cardH = Math.max(minH, Math.min(52, Math.floor((room - (count - 1) * gap) / count))), totalH = stack(cardH, gap);
    return { wide, heading, cardW, cardH, gap, x: (rc.width - cardW) / 2,
      startY: Math.max(top, Math.min((rc.height - totalH) / 2 + 16, rc.height - bottom - totalH)) };
  }
  const cardH = rc.height < 520 ? 64 : rc.height < 600 ? 76 : 92, gap = 12;
  const totalH = count * cardH + (count - 1) * gap;
  return { wide, heading: true, cardW, cardH, gap, x: (rc.width - cardW) / 2,
    startY: rc.height < 520 ? 84 : Math.max(104, (rc.height - totalH) / 2 + 20) };
}

export function renderScenarioSelect(rc: RenderContext, scenarios: readonly Scenario[], hovered: number | null = null): void {
  const { ctx, width, height } = rc;
  ctx.save();
  drawTerrain(ctx, 0, 0, width, height);
  const shade = ctx.createRadialGradient(width / 2, height * 0.46, 20, width / 2, height * 0.46, Math.max(width, height) * 0.7);
  shade.addColorStop(0, '#142620a0'); shade.addColorStop(0.55, '#101c1bdf'); shade.addColorStop(1, '#070f12fa');
  ctx.fillStyle = shade; ctx.fillRect(0, 0, width, height);
  const { wide, heading, cardW, cardH, gap, x: originX, startY } = scenarioLayout(rc, scenarios.length);
  // A section heading rather than a logo: the title screen owns the branding.
  ctx.strokeStyle = '#d5bd7d30'; ctx.lineWidth = 1; ctx.strokeRect(12.5, 12.5, width - 25, height - 25);
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  if (heading) {
    const headingY = startY - (wide ? 44 : 38);
    ctx.font = themeFont(wide ? 26 : width < 380 ? 18 : 21, 'bold');
    drawTextWithShadow(ctx, 'Choose your battle', width / 2, headingY, '#eed6a1', '#081311', 2);
    drawDecorativeLine(ctx, width / 2 - (wide ? 110 : 80), headingY + (wide ? 22 : 18), wide ? 220 : 160);
  }
  // Cards slimmer than 52px draw their two lines of text closer together.
  const squeeze = Math.min(0, cardH - 52) / 8;
  scenarios.forEach((scenario, i) => {
    const x = originX + (wide ? i * (cardW + gap) : 0);
    const y = startY + (wide ? 0 : i * (cardH + gap));
    const active = hovered === i;
    const card = ctx.createLinearGradient(x, y, x + cardW, y + cardH);
    card.addColorStop(0, active ? '#4d5540' : '#2e3c32f5'); card.addColorStop(1, '#101e1cf5');
    ctx.shadowColor = '#0007'; ctx.shadowBlur = 16; ctx.shadowOffsetY = 5;
    ctx.fillStyle = card; roundRect(ctx, x, y, cardW, cardH, 5); ctx.fill();
    ctx.shadowBlur = 0; ctx.shadowOffsetY = 0;
    ctx.strokeStyle = active ? '#edce8c' : '#bfa97470'; ctx.lineWidth = 1; ctx.stroke();
    ctx.strokeStyle = '#ddc78c18'; ctx.strokeRect(x + 5.5, y + 5.5, cardW - 11, cardH - 11);
    ctx.fillStyle = '#d7be7b'; ctx.fillRect(x, y + 15, 2, cardH - 30);
    const type = ['infantry', 'cavalry', 'artillery'][i] as UnitType;
    if (wide) {
      ctx.textAlign = 'left'; ctx.font = monoFont(10); ctx.fillStyle = '#bba779';
      ctx.fillText(`0${i + 1}  /  ${['SKIRMISH', 'TACTICAL BATTLE', 'TOTAL WAR'][i]}`, x + 22, y + 25);
      // A quiet halo separates the painted miniatures from the card surface.
      const halo = ctx.createRadialGradient(x + cardW / 2, y + 100, 0, x + cardW / 2, y + 100, 95);
      halo.addColorStop(0, '#c5b77c24'); halo.addColorStop(1, '#c5b77c00');
      ctx.fillStyle = halo; ctx.fillRect(x + 12, y + 35, cardW - 24, 130);
      drawRegiment(ctx, type, 1, x + cardW / 2, y + 90, 132);
      ctx.textAlign = 'center'; ctx.fillStyle = '#f4e7c8'; ctx.font = themeFont(22, 'bold');
      ctx.fillText(scenario.name, x + cardW / 2, y + 166, cardW - 32);
      ctx.fillStyle = '#b9c2af'; ctx.font = monoFont(10);
      ctx.fillText(scenario.description, x + cardW / 2, y + 192, cardW - 32);
      ctx.strokeStyle = '#cfb37730'; ctx.beginPath(); ctx.moveTo(x + 22, y + 211); ctx.lineTo(x + cardW - 22, y + 211); ctx.stroke();
      ctx.fillStyle = active ? '#ffe2a5' : '#ceb984'; ctx.font = monoFont(10, 'bold');
      ctx.fillText('TAKE COMMAND  →', x + cardW / 2, y + 232);
    } else {
      drawRegiment(ctx, type, 1, x + 48, y + cardH / 2, Math.min(79, cardH * 1.25));
      ctx.textAlign = 'left'; ctx.fillStyle = '#f4e7c8'; ctx.font = themeFont(width < 380 ? 16 : 18, 'bold');
      ctx.fillText(scenario.name, x + 96, y + cardH / 2 - 9 - 2 * squeeze, cardW - 128);
      ctx.fillStyle = '#b4bfaa'; ctx.font = monoFont(width < 380 ? 10 : 11);
      ctx.fillText(scenario.description, x + 96, y + cardH / 2 + 15 + 4 * squeeze, cardW - 125);
      ctx.fillStyle = '#cdb782'; ctx.font = themeFont(23); ctx.textAlign = 'right'; ctx.fillText('›', x + cardW - 16, y + cardH / 2);
    }
  });
  const footerY = startY + (wide ? cardH + 24 : scenarios.length * (cardH + gap)) + (height < 520 ? 6 : 18);
  if (footerY + 30 < height) {
    drawDecorativeLine(ctx, width / 2 - 80, footerY, 160);
    ctx.textAlign = 'center'; ctx.fillStyle = '#c4c5a7'; ctx.font = monoFont(10);
    ctx.fillText('HOLD THE LINE. TAKE THEIR FLAG.', width / 2, footerY + 24);
  }
  ctx.restore();
}

export function screenToScenario(rc: RenderContext, x: number, y: number, scenarioCount: number): number | null {
  const { wide, cardW, cardH, gap, x: originX, startY } = scenarioLayout(rc, scenarioCount);
  for (let i = 0; i < scenarioCount; i++) {
    const cardX = originX + (wide ? i * (cardW + gap) : 0);
    const cardY = startY + (wide ? 0 : i * (cardH + gap));
    if (x >= cardX && x <= cardX + cardW && y >= cardY && y <= cardY + cardH) return i;
  }
  return null;
}

// --- Hit testing (preserved exactly) ---

/** A compact centered formation shared by drawing, marching origins, and selection. */
export function reserveUnitLayout(rc: RenderContext, count: number, top: boolean) {
  const depth = rc.reserveHeight / (rc.cellSize * rc.groundScale);
  // Pick whichever row count yields the largest regiments; phones gain most from a second row.
  const fit = (rows: number) => {
    const columns = Math.ceil(count / rows), cellHeight = (rc.reserveHeight - 12) / rows;
    return { columns, cellHeight, size: Math.min(rc.cellSize * 0.46 * rc.unitScale, cellHeight * (rows > 1 ? 1.4 : 1.15),
      rc.cellSize * (rc.mobile ? 2.9 : 2.7) / Math.max(1, columns)) };
  };
  const { columns, cellHeight, size } = [fit(1), fit(2), fit(3)].reduce((best, next) => next.size > best.size * 1.05 ? next : best);
  const spacing = size / rc.cellSize;
  return Array.from({ length: count }, (_, index) => {
    const row = Math.floor(index / columns), column = index % columns;
    const rowCount = Math.min(columns, count - row * columns);
    const bx = GRID_COLS / 2 + (column - (rowCount - 1) / 2) * spacing;
    const by = (top ? -depth : GRID_ROWS) + (12 + (row + 0.5) * cellHeight) / (rc.cellSize * rc.groundScale);
    const center = boardToScreen(rc, bx, by);
    return { index, ...center, size, left: bx - spacing / 2, right: bx + spacing / 2,
      upper: by - cellHeight / (2 * rc.cellSize * rc.groundScale), lower: by + cellHeight / (2 * rc.cellSize * rc.groundScale) };
  });
}

export function screenToGrid(
  rc: RenderContext,
  screenX: number,
  screenY: number,
  flipped: boolean,
  reserveCounts?: { p1: number; p2: number },
  state?: GameState,
  moveSquares: Position[] = []
): { type: 'grid'; pos: Position; unitIndex: number } | { type: 'reserve'; player: Player; unitIndex: number } | { type: 'endTurn' } | { type: 'primary' } | { type: 'retreat' } | { type: 'quickFormation' } | null {
  const { cellSize, reserveHeight } = rc;

  const buttons = battleButtons(rc);
  if (screenY >= buttons.y && screenY <= buttons.y + buttons.height) {
    if (buttons.quickWidth && screenX >= buttons.quickX && screenX <= buttons.quickX + buttons.quickWidth) return { type: 'quickFormation' };
    if (screenX >= buttons.retreatX && screenX <= buttons.retreatX + 80) return { type: 'retreat' };
    if (screenX >= buttons.x && screenX <= buttons.x + buttons.endWidth) return primaryAction && state?.phase === 'playing' ? { type: 'primary' } : { type: 'endTurn' };
    return null;
  }

  const ground = screenToBoard(rc, screenX, screenY);
  const depth = reserveHeight / (cellSize * rc.groundScale);
  if (ground.x >= 0 && ground.x < GRID_COLS &&
      ((ground.y >= -depth && ground.y < 0) || (ground.y >= GRID_ROWS && ground.y < GRID_ROWS + depth))) {
    const top = ground.y < 0;
    const player: Player = top ? (flipped ? 1 : 2) : (flipped ? 2 : 1);
    const count = reserveCounts ? (player === 1 ? reserveCounts.p1 : reserveCounts.p2) : 0;
    const slot = reserveUnitLayout(rc, count, top).find(s => ground.x >= s.left && ground.x < s.right && ground.y >= s.upper && ground.y <= s.lower);
    return { type: 'reserve', player, unitIndex: slot?.index ?? -1 };
  }

  if (ground.x >= 0 && ground.x < GRID_COLS && ground.y >= 0 && ground.y < GRID_ROWS) {
    const displayCol = Math.floor(ground.x);
    const displayRow = Math.floor(ground.y);
    const col = flipped ? GRID_COLS - 1 - displayCol : displayCol;
    const row = flipped ? displayRow : GRID_ROWS - 1 - displayRow;
    const units = state?.grid[row]?.[col]?.units ?? [];
    const layout = regimentLayout(units.length);
    // On a valid destination the bottom strip holds the MOVE HERE label (sized as in drawBottomLabel),
    // so a tap there counts as open ground even where it overlaps a regiment.
    if (moveSquares.some(m => m.col === col && m.row === row)) {
      const labelCell = cellSize * (0.9 + 0.1 * (displayRow + 0.5) / GRID_ROWS);
      const labelTop = boardToScreen(rc, displayCol + 0.5, displayRow + 1).y - clamp(labelCell * 0.14, 12, 16) - 6;
      if (screenY >= labelTop) return { type: 'grid', pos: { col, row }, unitIndex: -1 };
    }
    let unitIndex = -1;
    let nearest = Infinity;
    layout.slice(0, units.length).forEach((slot, i) => {
      const center = boardToScreen(rc, displayCol + slot.x, displayRow + slot.y);
      const dx = (screenX - center.x) / cellSize, dy = (screenY - center.y) / cellSize;
      const distance = dx * dx + dy * dy;
      // Compact selection bounds leave generous ground for moving into occupied tiles.
      const hitSize = 1 / 3;
      if (Math.abs(dx) <= hitSize * 0.47 && Math.abs(dy) <= hitSize * 0.5 && distance < nearest) {
        nearest = distance;
        unitIndex = i;
      }
    });

    return { type: 'grid', pos: { col, row }, unitIndex };
  }

  return null;
}
