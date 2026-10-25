// src/render/layout.ts
// Where things sit on the battle screen: board cells, the bars and buttons, reserve slots, and hit testing for taps.
import type { GameState, Player, Position } from '../types';
import { boardToScreen, screenToBoard } from '../battlefield-view';
import { regimentLayout } from '../art';
import { barOrders, clamp, primaryAction, type RenderContext } from './context';

export function gridCellScreen(
  rc: RenderContext,
  pos: Position,
  gridTop: number,
  flipped: boolean
): { x: number; y: number } {
  const displayCol = flipped ? rc.cols - 1 - pos.col : pos.col;
  const displayRow = flipped ? rc.rows - 1 - pos.row : pos.row;
  return boardToScreen(rc, displayCol, rc.rows - 1 - displayRow);
}

// --- Bars and buttons ---

/** The bars above and below the battlefield: as wide as the board, but never too narrow for their labels
 *  (landscape phones shrink the board well below the canvas width). */
export function barSpan(rc: RenderContext, margin: number) {
  const width = Math.min(rc.width - margin * 2, Math.max(rc.cellSize * rc.cols, 320));
  return { x: Math.max(margin, Math.round(rc.gridOffsetX + (rc.cellSize * rc.cols - width) / 2)), width };
}

/** The bottom bar: the main button, then on phones the selection's orders and Undo, then Concede. Two orders take
 *  Concede's room, so the main button keeps enough width for its label. */
export function battleButtons(rc: RenderContext) {
  const { x, width } = barSpan(rc, 12);
  const y = rc.height - rc.buttonBarHeight + 5;
  const quickWidth = rc.mobile && rc.deployment ? Math.min(140, (width - 96) * 0.6) : 0;
  const undoWidth = rc.mobile && !rc.deployment ? 44 : 0;
  const orders = rc.mobile && !rc.deployment ? barOrders : 0;
  const orderWidth = orders ? 80 : 0;
  const retreatWidth = orders > 1 ? 0 : 80;
  const endWidth = width - (retreatWidth ? retreatWidth + 8 : 0) - (quickWidth ? quickWidth + 8 : 0) - orders * (orderWidth + 8) - (undoWidth ? undoWidth + 8 : 0);
  const orderX = x + endWidth + 8;
  return { x, y, endWidth, orderX, orderWidth, undoX: orderX + orders * (orderWidth + 8), undoWidth, quickX: x + endWidth + 8, quickWidth,
    retreatX: x + width - retreatWidth, retreatWidth, height: rc.buttonBarHeight - 10 };
}

/** The strip above the battlefield: the top status bar and the enemy's reserve. */
export function upperStrip(rc: RenderContext) {
  const x = Math.max(8, rc.gridOffsetX);
  return { x, y: 0, width: Math.min(rc.width - 16, rc.cellSize * rc.cols), height: rc.gridOffsetY + rc.reserveHeight };
}

// --- Reserve slots and hit testing ---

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
    const bx = rc.cols / 2 + (column - (rowCount - 1) / 2) * spacing;
    const by = (top ? -depth : rc.rows) + (12 + (row + 0.5) * cellHeight) / (rc.cellSize * rc.groundScale);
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
    if (buttons.retreatWidth && screenX >= buttons.retreatX && screenX <= buttons.retreatX + buttons.retreatWidth) return { type: 'retreat' };
    if (screenX >= buttons.x && screenX <= buttons.x + buttons.endWidth) return primaryAction && state?.phase === 'playing' ? { type: 'primary' } : { type: 'endTurn' };
    return null;
  }

  const ground = screenToBoard(rc, screenX, screenY);
  const depth = reserveHeight / (cellSize * rc.groundScale);
  if (ground.x >= 0 && ground.x < rc.cols &&
      ((ground.y >= -depth && ground.y < 0) || (ground.y >= rc.rows && ground.y < rc.rows + depth))) {
    const top = ground.y < 0;
    const player: Player = top ? (flipped ? 1 : 2) : (flipped ? 2 : 1);
    const count = reserveCounts ? (player === 1 ? reserveCounts.p1 : reserveCounts.p2) : 0;
    const slot = reserveUnitLayout(rc, count, top).find(s => ground.x >= s.left && ground.x < s.right && ground.y >= s.upper && ground.y <= s.lower);
    return { type: 'reserve', player, unitIndex: slot?.index ?? -1 };
  }

  if (ground.x >= 0 && ground.x < rc.cols && ground.y >= 0 && ground.y < rc.rows) {
    const displayCol = Math.floor(ground.x);
    const displayRow = Math.floor(ground.y);
    const col = flipped ? rc.cols - 1 - displayCol : displayCol;
    const row = flipped ? displayRow : rc.rows - 1 - displayRow;
    const units = state?.grid[row]?.[col]?.units ?? [];
    const layout = regimentLayout(units.length);
    // On a valid destination the bottom strip holds the MOVE HERE label (sized as in drawBottomLabel),
    // so a tap there counts as open ground even where it overlaps a regiment.
    if (moveSquares.some(m => m.col === col && m.row === row)) {
      const labelCell = cellSize * (0.9 + 0.1 * (displayRow + 0.5) / rc.rows);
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
