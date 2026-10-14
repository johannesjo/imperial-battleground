// src/input.ts
import type { GameState, Position } from './types';
import type { RenderContext } from './renderer';
import { screenToGrid } from './renderer';

export type GameAction =
  | { type: 'selectGrid'; col: number; row: number; unitIndex: number }
  | { type: 'selectReserve'; player: 1 | 2; unitIndex: number }
  | { type: 'quickFormation' }
  | { type: 'endTurn' }
  | { type: 'primary' }
  | { type: 'retreat' }
  | { type: 'tap'; x: number; y: number };

export function setupInput(
  canvas: HTMLCanvasElement,
  getRc: () => RenderContext,
  flipped: () => boolean,
  onAction: (action: GameAction) => void,
  getReserveCounts?: () => { p1: number; p2: number },
  rawTapOnly?: () => boolean,
  getState?: () => GameState,
  getMoveSquares?: () => Position[]
): void {
  function handlePointer(e: PointerEvent) {
    if (e.button !== 0) return;
    e.preventDefault();
    const rect = canvas.getBoundingClientRect();
    // Convert to CSS pixel space (matches rendering coordinate system)
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;

    if (rawTapOnly?.()) {
      onAction({ type: 'tap', x, y });
      return;
    }

    const hit = screenToGrid(getRc(), x, y, flipped(), getReserveCounts?.(), getState?.(), getMoveSquares?.());

    if (!hit) {
      onAction({ type: 'tap', x, y });
      return;
    }

    switch (hit.type) {
      case 'grid':
        onAction({ type: 'selectGrid', col: hit.pos.col, row: hit.pos.row, unitIndex: hit.unitIndex });
        break;
      case 'reserve':
        onAction({ type: 'selectReserve', player: hit.player, unitIndex: hit.unitIndex });
        break;
      case 'quickFormation':
        onAction({ type: 'quickFormation' });
        break;
      case 'endTurn':
        onAction({ type: 'endTurn' });
        break;
      case 'primary':
        onAction({ type: 'primary' });
        break;
      case 'retreat':
        onAction({ type: 'retreat' });
        break;
    }
  }

  canvas.addEventListener('pointerdown', handlePointer);

  // The canvas acts on pointerdown, so a tap can swap in another screen (menu, horde reward) while the finger
  // is still down. The click the browser fires on release would then land on that new screen: swallow it.
  // Tracked per pointer, so a second finger lifting elsewhere neither eats its own click nor disarms this one.
  let armedId = -1;
  let swallowClickUntil = 0;
  // A fresh tap elsewhere is a real click; the canvas re-arms on its own pointerdown, which runs after this.
  document.addEventListener('pointerdown', e => { if (e.isPrimary) { armedId = -1; swallowClickUntil = 0; } }, true);
  // Capped rather than open-ended, in case the WebView loses the finger's pointerup.
  canvas.addEventListener('pointerdown', e => { if (e.button === 0) { armedId = e.pointerId; swallowClickUntil = performance.now() + 10_000; } });
  document.addEventListener('pointerup', e => { if (e.pointerId === armedId) { armedId = -1; swallowClickUntil = performance.now() + 500; } }, true);
  // No click follows a cancelled touch (e.g. the system back gesture), so there is nothing to swallow.
  document.addEventListener('pointercancel', e => { if (e.pointerId === armedId) { armedId = -1; swallowClickUntil = 0; } }, true);
  document.addEventListener('click', event => {
    // Programmatic clicks (the Android back button) never come from the tap. Not `detail`: the ghost click has 0 too.
    if (!event.isTrusted || performance.now() > swallowClickUntil) return;
    swallowClickUntil = 0;
    if (event.target === canvas) return;
    event.stopPropagation(); event.preventDefault();
  }, true);
}
