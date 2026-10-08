import { expect, test } from 'bun:test';
import { forecastMove } from '../forecast';
import { createInitialState, createUnit } from '../game-state';
import { moveUnit } from '../actions';
import { animatedTroops } from '../battle-animation';
import type { GameState, GridRow, Unit } from '../types';

function field(placements: Array<[number, number, Unit]>): GameState {
  const state = createInitialState();
  return { ...state, phase: 'playing', grid: state.grid.map((row, r) => row.map((sq, c) => ({ ...sq,
    units: placements.filter(([x, y]) => x === c && y === r).map(([, , u]) => u),
  })) as unknown as GridRow) };
}

test('movement previews leave state untouched and explain lost fire and a broken square', () => {
  const unit = createUnit('infantry', 1, 3);
  const state = field([[0, 0, unit], [2, 3, createUnit('infantry', 2, 3)]]);
  const snapshot = structuredClone(state);
  const preview = forecastMove(state, [unit.id], { col: 0, row: 0 }, { col: 0, row: 1 })!;
  expect(preview.notes.join(' ')).toContain('cannot fire after moving');
  expect(preview.notes.join(' ')).not.toContain('square');
  expect(state).toEqual(snapshot);
  const formed = field([[0, 0, { ...unit, square: true }], [2, 3, createUnit('infantry', 2, 3)]]);
  expect(forecastMove(formed, [unit.id], { col: 0, row: 0 }, { col: 0, row: 1 })!.notes).toContain('Marching off breaks the square formation.');
  expect(forecastMove(state, [unit.id], { col: 0, row: 0 }, { col: 0, row: 2 })).toBeNull();
});

test('cavalry route follows the same legal corner as its march and reports charge eligibility', () => {
  const unit = createUnit('cavalry', 1, 3);
  const state = field([[0, 0, unit], [2, 0, createUnit('infantry', 2, 3)]]);
  const from = { col: 0, row: 0 }, to = { col: 1, row: 1 };
  const preview = forecastMove(state, [unit.id], from, to)!;
  expect(preview.route).toEqual([from, { col: 0, row: 1 }, to]);
  expect(preview.notes.join(' ')).toContain('cannot attack');
  const midpoint = animatedTroops({ before: state, after: moveUnit(state, unit.id, from, to), startedAt: 0, duration: 650 }, 0.5, false).find(p => p.unit.id === unit.id)!;
  expect(midpoint.x).toBeCloseTo(0.5); expect(midpoint.y).toBeCloseTo(2.5);
  const short = forecastMove(state, [unit.id], from, { col: 0, row: 1 })!;
  expect(short.notes.join(' ')).toContain('can still charge');
  const noOrders = forecastMove({ ...state, actionPoints: 0 }, [unit.id], from, { col: 0, row: 1 })!;
  expect(noOrders.notes.join(' ')).toContain('no attack orders remain');
});

test('leaving the flag warns about a legal enemy capture on the next turn', () => {
  const guard = createUnit('infantry', 1, 3);
  const state = field([[1, 0, guard], [1, 1, { ...createUnit('cavalry', 2, 3), hasMoved: true, hasAttacked: true }]]);
  const preview = forecastMove(state, [guard.id], { col: 1, row: 0 }, { col: 0, row: 0 })!;
  expect(preview.exposesFlag).toBe(true);
  expect(preview.notes.join(' ')).toContain('exposes your flag');
});

test('deployment and group previews obey capacity and report winning captures', () => {
  const unit = createUnit('infantry', 1, 3), other = createUnit('infantry', 1, 2);
  const state = field([[1, 2, unit], [1, 2, other], [0, 0, createUnit('infantry', 2, 3)]]);
  expect(forecastMove(state, [unit.id, other.id], { col: 1, row: 2 }, { col: 1, row: 3 })!.wins).toBe(true);
  const reserveState = { ...state, p1Reserve: [createUnit('cavalry', 1, 2)] };
  const id = reserveState.p1Reserve[0]!.id;
  expect(forecastMove(reserveState, [id], null, { col: 2, row: 0 })!.notes).toContain('Reinforcements can act next turn.');
  expect(forecastMove(reserveState, [id], null, { col: 0, row: 0 })).toBeNull();
  const full = { ...field([[2, 0, unit], [2, 0, other], [2, 0, createUnit('infantry', 1, 2)], [0, 3, createUnit('infantry', 2, 2)]]), p1Reserve: reserveState.p1Reserve };
  expect(forecastMove(full, [id], null, { col: 2, row: 0 })).toBeNull();
});
