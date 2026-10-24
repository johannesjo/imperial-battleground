/** A straight battlefield with slight recession; upright troop sizes stay constant. */
export const GROUND_SCALE = 0.84;
const RECESSION = 0.10;
/** `cols` and `rows`: the board's size, 3 by 4 unless given (the Open Field is 5 by 5). */
interface BoardLayout { cellSize: number; gridOffsetX: number; gridOffsetY: number; reserveHeight: number; groundScale: number; cols?: number; rows?: number }

/** Board coordinates are measured in cells from the visible top-left corner. */
export function boardToScreen(rc: BoardLayout, x: number, y: number) {
  const width = 1 - RECESSION + RECESSION * y / (rc.rows ?? 4), centre = (rc.cols ?? 3) / 2;
  return { x: rc.gridOffsetX + (centre + (x - centre) * width) * rc.cellSize,
    y: rc.gridOffsetY + rc.reserveHeight + y * rc.cellSize * rc.groundScale };
}
export function screenToBoard(rc: BoardLayout, x: number, y: number) {
  const depth = (y - rc.gridOffsetY - rc.reserveHeight) / (rc.cellSize * rc.groundScale);
  const width = 1 - RECESSION + RECESSION * depth / (rc.rows ?? 4), centre = (rc.cols ?? 3) / 2;
  return { x: centre + ((x - rc.gridOffsetX) / rc.cellSize - centre) / width, y: depth };
}

/** Board-space corner of a tile as the player sees the board: Red's view is turned around. */
export function displayCell(rc: Pick<BoardLayout, 'cols' | 'rows'>, pos: { col: number; row: number }, flipped: boolean) {
  const cols = rc.cols ?? 3, rows = rc.rows ?? 4;
  return { x: flipped ? cols - 1 - pos.col : pos.col, y: flipped ? pos.row : rows - 1 - pos.row };
}
