import { expect, test } from 'bun:test';
import { moveUnits } from '../actions';
import { BattleRecording, replayBattle, stateFingerprint } from '../commands';
import { createInitialState, createUnit } from '../game-state';
import { getValidGroupMoves } from '../rules';
import type { GameState, GridRow, Position, Unit } from '../types';

/** Blue also keeps musketeers in reserve: an army of nothing but guns has already lost. */
function place(units: Array<[Unit, Position]>): GameState {
  const state = createInitialState();
  return { ...state, phase: 'playing', currentPlayer: 1, p1Reserve: [createUnit('infantry', 1, 2)], p2Reserve: [], grid: state.grid.map((row, r) => row.map((sq, c) => ({
    ...sq, terrain: undefined, units: units.filter(([, p]) => p.col === c && p.row === r).map(([u]) => u),
  })) as unknown as GridRow) };
}

test('guns on one tile move left or right together, along the home row only', () => {
  const a = createUnit('artillery', 1, 2), b = createUnit('artillery', 1, 2);
  const state = place([[a, { col: 1, row: 0 }], [b, { col: 1, row: 0 }], [createUnit('infantry', 2, 2), { col: 1, row: 3 }]]);
  expect(getValidGroupMoves(state, [a, b], { col: 1, row: 0 })).toEqual([{ col: 0, row: 0 }, { col: 2, row: 0 }]);
  const moved = moveUnits(state, [a.id, b.id], { col: 1, row: 0 }, { col: 2, row: 0 });
  expect(moved.grid[0]![2]!.units.map(u => u.id)).toEqual([a.id, b.id]);
  expect(moveUnits(state, [a.id, b.id], { col: 1, row: 0 }, { col: 1, row: 1 })).toBe(state);
});

test('guns escorted by musketeers stay on the home row', () => {
  const gun = createUnit('artillery', 1, 2), musketeers = createUnit('infantry', 1, 2);
  const state = place([[gun, { col: 0, row: 0 }], [musketeers, { col: 0, row: 0 }], [createUnit('infantry', 2, 2), { col: 2, row: 3 }]]);
  expect(getValidGroupMoves(state, [gun, musketeers], { col: 0, row: 0 })).toEqual([{ col: 1, row: 0 }]);
});

test('gun formations replay as one move each', () => {
  const a = createUnit('artillery', 1, 2), b = createUnit('artillery', 1, 2);
  const before = place([[a, { col: 1, row: 0 }], [b, { col: 1, row: 0 }], [createUnit('infantry', 2, 2), { col: 1, row: 3 }]]);
  const after = moveUnits(before, [a.id, b.id], { col: 1, row: 0 }, { col: 0, row: 0 });
  const recording = new BattleRecording();
  recording.capture(before, after);
  const replay = recording.export()!;
  expect(replay.commands.map(c => c.command)).toEqual([
    { type: 'move', ids: [a.id], from: { col: 1, row: 0 }, to: { col: 0, row: 0 } },
    { type: 'move', ids: [b.id], from: { col: 1, row: 0 }, to: { col: 0, row: 0 } },
  ]);
  expect(stateFingerprint(replayBattle(replay).at(-1)!)).toBe(stateFingerprint(after));
});
