import { describe, expect, test } from 'bun:test';
import { boardToScreen, screenToBoard } from '../battlefield-view';
import { battleButtons, screenToGrid, reserveUnitLayout, screenToScenario, renderScenarioSelect, setBarOrders, setPrimaryAction } from '../renderer';
import type { RenderContext } from '../renderer';
import { createInitialState, createUnit } from '../game-state';
import { drawRegiment, regimentLayout } from '../art';
import { assaultVerb, SCENARIOS, type GridRow } from '../types';

// Pointer geometry does not need a browser canvas.
const rc = { width: 390, height: 728, cellSize: 120, groundScale: 0.84, gridOffsetX: 15,
  gridOffsetY: 58, reserveHeight: 42, unitScale: 1, statusBarHeight: 36, buttonBarHeight: 48, cols: 3, rows: 4 } as RenderContext;

function stateWithRegiments(count: number) {
  const state = createInitialState();
  return { ...state, grid: state.grid.map((row, r) => row.map((sq, c) => ({ ...sq,
    units: r === 0 && c === 0 ? Array.from({ length: count }, () => createUnit('infantry', 1, 3)) : [],
  })) as unknown as GridRow) };
}

function hit(count: number, x: number, y: number, flipped = false) {
  const point = boardToScreen(rc, (flipped ? 2 : 0) + x, (flipped ? 0 : 3) + y);
  return screenToGrid(rc, point.x, point.y, flipped, undefined, stateWithRegiments(count));
}

describe('perspective formation input', () => {
  test('the main button carries out a lined-up order, and ends the turn otherwise', () => {
    const b = battleButtons(rc), state = { ...stateWithRegiments(1), phase: 'playing' as const };
    const tap = () => screenToGrid(rc, b.x + 10, b.y + b.height / 2, false, undefined, state);
    expect(tap()).toEqual({ type: 'endTurn' });
    setPrimaryAction({ label: 'FIRE · 48 DAMAGE', short: 'FIRE', ready: true });
    expect(tap()).toEqual({ type: 'primary' });
    expect(screenToGrid(rc, b.x + 10, b.y + b.height / 2, false, undefined, { ...state, phase: 'deployment' })).toEqual({ type: 'endTurn' });
    expect(screenToGrid(rc, b.x + 10, b.y + b.height / 2, false)).toEqual({ type: 'endTurn' });
    setPrimaryAction(null);
    expect(tap()).toEqual({ type: 'endTurn' });
  });
  test('phones fit the selection\'s orders into the bottom bar, two of them in Concede\'s room', () => {
    const phone = { ...rc, mobile: true, deployment: false, width: 360 }, state = { ...stateWithRegiments(1), phase: 'playing' as const };
    const tap = (x: number) => screenToGrid(phone, x, battleButtons(phone).y + 5, false, undefined, state);
    for (const orders of [0, 1, 2]) {
      setBarOrders(orders);
      const b = battleButtons(phone);
      expect(b.endWidth).toBeGreaterThanOrEqual(96);
      expect(b.orderX + orders * (b.orderWidth + 8) + b.undoWidth).toBeLessThanOrEqual(b.retreatWidth ? b.retreatX - 8 : b.x + 336);
      expect(b.retreatWidth).toBe(orders > 1 ? 0 : 80);
      expect(tap(b.x + b.endWidth - 1)).toEqual({ type: 'endTurn' });
      // The order and Undo buttons are HTML laid over the bar: the canvas leaves their taps alone.
      if (orders) expect(tap(b.orderX + 1)).toBeNull();
    }
    expect(tap(battleButtons(phone).x + 335)).toBeNull();
    setBarOrders(0);
    expect(tap(battleButtons(phone).x + 335)).toEqual({ type: 'retreat' });
  });
  test('assaults are named for who carries them out', () => {
    expect(assaultVerb(['infantry', 'artillery'])).toBe('FIRE');
    expect(assaultVerb(['cavalry', 'cavalry'])).toBe('CHARGE');
    expect(assaultVerb(['cavalry', 'infantry'])).toBe('ATTACK');
  });
  test('the MOVE HERE strip counts as ground only on valid destinations', () => {
    const shallow = { ...rc, cellSize: 90, groundScale: 0.6 };
    const point = boardToScreen(shallow, 0.5, 3 + 0.52);
    const y = point.y + 90 / 6 - 1; // lower edge of the middle regiment's hit box, inside the label strip
    const state = stateWithRegiments(3);
    expect(screenToGrid(shallow, point.x, y, false, undefined, state)).toMatchObject({ unitIndex: 1 });
    expect(screenToGrid(shallow, point.x, y, false, undefined, state, [{ col: 0, row: 0 }])).toMatchObject({ unitIndex: -1 });
  });
  test('each strength point renders one same-size figure, including zero survivors', () => {
    for (let strength = 0; strength <= 5; strength++) {
      const widths: number[] = [];
      const ctx = { save() {}, restore() {}, translate() {}, scale() {},
        fillRect(_x: number, _y: number, width: number) { widths.push(width); },
      } as unknown as CanvasRenderingContext2D;
      drawRegiment(ctx, 'infantry', 1, 0, 0, 100, 'west', strength);
      expect(widths).toHaveLength(strength);
      for (const width of widths) expect(width).toBe(27.5);
    }
  });
  test('regiments retain the same scale as squares fill or empty', () => {
    const loneSize = regimentLayout(1)[0]!.size;
    expect(loneSize).toBe(0.46);
    for (const count of [2, 3]) {
      for (const slot of regimentLayout(count)) expect(slot.size).toBe(loneSize);
    }
  });
  test('projection round trips every cell and orientation without changing scale', () => {
    for (let x = 0; x <= 3; x += 0.25) for (let y = 0; y <= 4; y += 0.25) {
      const screen = boardToScreen(rc, x, y);
      const board = screenToBoard(rc, screen.x, screen.y);
      expect(board.x).toBeCloseTo(x); expect(board.y).toBeCloseTo(y);
    }
  });
  test('the taller mobile board keeps hit targets and reserve regions aligned', () => {
    const mobile = { ...rc, cellSize: 127, groundScale: 1.05, gridOffsetX: 4, reserveHeight: 30 };
    for (const flipped of [false, true]) {
      for (const [index, slot] of regimentLayout(3).entries()) {
        const point = boardToScreen(mobile, (flipped ? 2 : 0) + slot.x, (flipped ? 0 : 3) + slot.y);
        expect(screenToGrid(mobile, point.x, point.y, flipped, undefined, stateWithRegiments(3)))
          .toMatchObject({ type: 'grid', unitIndex: index, pos: { col: 0, row: 0 } });
        const board = screenToBoard(mobile, point.x, point.y);
        expect(board.x).toBeCloseTo((flipped ? 2 : 0) + slot.x);
        expect(board.y).toBeCloseTo((flipped ? 0 : 3) + slot.y);
      }
      const reserve = boardToScreen(mobile, 1.5, 4);
      expect(screenToGrid(mobile, reserve.x, reserve.y + 10, flipped, { p1: 1, p2: 1 }, stateWithRegiments(3)))
        .toMatchObject({ type: 'reserve', player: flipped ? 2 : 1 });
    }
  });
  test('the field stays centered, recedes at the far edge, and rejects outside ground', () => {
    const near = boardToScreen(rc, 1.5, 4), far = boardToScreen(rc, 1.5, 0);
    expect(near.x).toBe(far.x);
    const width = (y: number) => boardToScreen(rc, 3, y).x - boardToScreen(rc, 0, y).x;
    expect(width(0)).toBeCloseTo(width(4) * 0.9);
    const outside = boardToScreen(rc, -0.05, 0.5);
    expect(screenToGrid(rc, outside.x, outside.y, false)).toBeNull();
  });
  test('a lone centered regiment is selectable', () => {
    expect(hit(1, 0.5, 0.52)).toEqual({ type: 'grid', pos: { col: 0, row: 0 }, unitIndex: 0 });
  });
  test('two regiments stand in the left and middle slots with distinct hit targets', () => {
    for (const flipped of [false, true]) {
      expect(hit(2, 1 / 6, 0.52, flipped)).toMatchObject({ unitIndex: 0 });
      expect(hit(2, 0.5, 0.52, flipped)).toMatchObject({ unitIndex: 1 });
    }
  });
  test('three regiments stand side by side and remain independently selectable', () => {
    const slots = regimentLayout(3);
    expect(new Set(slots.map(s => s.y)).size).toBe(1);
    for (const flipped of [false, true]) for (const [index, slot] of slots.entries()) {
      expect(hit(3, slot.x, slot.y, flipped)).toMatchObject({ unitIndex: index });
    }
  });
  test('every regiment is selectable in the compact reserve formation', () => {
    for (const count of [1, 3, 7, 12]) for (const top of [false, true]) for (const flipped of [false, true]) {
      for (const slot of reserveUnitLayout(rc, count, top)) {
        expect(screenToGrid(rc, slot.x, slot.y, flipped, { p1: count, p2: count }))
          .toEqual({ type: 'reserve', player: top ? (flipped ? 1 : 2) : (flipped ? 2 : 1), unitIndex: slot.index });
      }
    }
  });
  test('small reserves sit together at the center instead of spreading across tiles', () => {
    for (const top of [false, true]) {
      const slots = reserveUnitLayout(rc, 3, top);
      expect(slots[0]!.y).toBe(slots[2]!.y);
      expect(slots[2]!.x - slots[0]!.x).toBeLessThan(rc.cellSize);
      expect((slots[0]!.x + slots[2]!.x) / 2).toBeCloseTo(rc.gridOffsetX + rc.cellSize * 1.5);
    }
  });
  test('empty ground stays available for moving into a friendly cell', () => {
    for (const flipped of [false, true]) {
      for (const count of [1, 2]) {
        for (const [x, y] of [[0.15, 0.2], [0.85, 0.86], [0.5, 0.9]]) {
          expect(hit(count, x!, y!, flipped)).toMatchObject({ type: 'grid', unitIndex: -1 });
        }
      }
      // The empty right slot of a two-regiment cell is open ground for the third.
      expect(hit(2, 5 / 6, 0.52, flipped)).toMatchObject({ type: 'grid', unitIndex: -1 });
    }
  });
  test('rotating the board preserves regiment selection and grid coordinates', () => {
    expect(hit(3, 5 / 6, 0.52, true)).toEqual({ type: 'grid', pos: { col: 0, row: 0 }, unitIndex: 2 });
  });
  test('mobile deployment buttons have separate Ready, Quick formation, and Reset targets', () => {
    const mobile = { ...rc, mobile: true, deployment: true };
    expect(screenToGrid(mobile, 70, 700, false)?.type).toBe('endTurn');
    expect(screenToGrid(mobile, 210, 700, false)?.type).toBe('quickFormation');
    expect(screenToGrid(mobile, 335, 700, false)?.type).toBe('retreat');
    expect(screenToGrid({ ...mobile, deployment: false }, 210, 700, false)?.type).toBe('endTurn');
  });
  test('only visible command buttons can end the turn or retreat', () => {
    const state = stateWithRegiments(1);
    expect(screenToGrid(rc, 80, 700, false, undefined, state)?.type).toBe('endTurn');
    expect(screenToGrid(rc, 335, 700, false, undefined, state)?.type).toBe('retreat');
    expect(screenToGrid(rc, 3, 700, false, undefined, state)).toBeNull();
    // The DOM Undo control owns this slot; it must never trigger End Turn underneath.
    expect(screenToGrid({ ...rc, mobile: true }, 270, 700, false, undefined, state)).toBeNull();
  });
});

// Capture actual painted card rectangles, then exercise their pointer boundaries.
test('scenario cards remain visible and hit-test correctly at phone and desktop sizes', () => {
  for (const [width, height] of [[320, 440], [390, 804], [900, 552], [900, 600], [1536, 958]]) {
    const cards: { x: number; y: number; width: number; height: number }[] = [];
    const noop = () => {};
    const ctx = new Proxy({}, { get: (_target, key) => {
      if (key === 'createLinearGradient' || key === 'createRadialGradient') return () => ({ addColorStop: noop });
      if (key === 'strokeRect') return (x: number, y: number, w: number, h: number) => {
        // Each scenario has one inset rectangular border; the outer frame is taller.
        if (h < 300) cards.push({ x: x - 5.5, y: y - 5.5, width: w + 11, height: h + 11 });
      };
      return noop;
    } }) as CanvasRenderingContext2D;
    const layout = { ...rc, width: width!, height: height!, ctx };
    renderScenarioSelect(layout, SCENARIOS);
    expect(cards).toHaveLength(SCENARIOS.length);
    cards.forEach((card, index) => {
      expect(card.y).toBeGreaterThan(0);
      expect(card.y + card.height).toBeLessThan(height!);
      expect(screenToScenario(layout, card.x + card.width / 2, card.y + card.height / 2, cards.length)).toBe(index);
      expect(screenToScenario(layout, card.x - 1, card.y + card.height / 2, cards.length)).toBeNull();
      expect(screenToScenario(layout, card.x + card.width / 2, card.y + card.height + 1, cards.length)).toBeNull();
    });
  }
});
