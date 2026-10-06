/** A straight battlefield with slight recession; upright troop sizes stay constant. */
export const GROUND_SCALE = 0.84;
const RECESSION = 0.10;
interface BoardLayout { cellSize: number; gridOffsetX: number; gridOffsetY: number; reserveHeight: number; groundScale: number }

/** Board coordinates are measured in cells from the visible top-left corner. */
export function boardToScreen(rc: BoardLayout, x: number, y: number) {
  const width = 1 - RECESSION + RECESSION * y / 4;
  return { x: rc.gridOffsetX + (1.5 + (x - 1.5) * width) * rc.cellSize,
    y: rc.gridOffsetY + rc.reserveHeight + y * rc.cellSize * rc.groundScale };
}
export function screenToBoard(rc: BoardLayout, x: number, y: number) {
  const depth = (y - rc.gridOffsetY - rc.reserveHeight) / (rc.cellSize * rc.groundScale);
  const width = 1 - RECESSION + RECESSION * depth / 4;
  return { x: 1.5 + ((x - rc.gridOffsetX) / rc.cellSize - 1.5) / width, y: depth };
}
