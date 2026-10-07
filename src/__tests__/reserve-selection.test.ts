import { expect, test } from 'bun:test';
import { createInitialState, getReserve, sortedReserve } from '../game-state';
import { createDeploymentState, placeDeployments } from '../deployment';
import { deployUnits } from '../actions';
import { BattleRecording, replayBattle, stateFingerprint } from '../commands';
import { forecastMove } from '../forecast';
import { SCENARIOS } from '../types';

test('reserves display grouped by type, strongest first, without reordering the battle state', () => {
  const state = createInitialState(SCENARIOS[2]!);
  const sorted = sortedReserve(state, 1);
  expect(sorted.map(u => u.type)).toEqual([...sorted].map(u => u.type).sort((a, b) =>
    ['infantry', 'cavalry', 'artillery'].indexOf(a) - ['infantry', 'cavalry', 'artillery'].indexOf(b)));
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i]!.type === sorted[i - 1]!.type) expect(sorted[i]!.level).toBeLessThanOrEqual(sorted[i - 1]!.level);
  }
  expect(sorted).toHaveLength(state.p1Reserve.length);
  expect(state.p1Reserve).toBe(getReserve(state, 1));
});

test('several reserve regiments deploy together during setup; extras stay in reserve', () => {
  const state = createDeploymentState(SCENARIOS[2]!);
  const ids = sortedReserve(state, 1).slice(0, 4).map(u => u.id);
  const next = placeDeployments(state, ids, { col: 1, row: 0 });
  expect(next.grid[0]![1]!.units.map(u => u.id)).toEqual(ids.slice(0, 3));
  expect(next.p1Reserve.map(u => u.id)).toContain(ids[3]!);
  expect(placeDeployments(state, ids, { col: 1, row: 1 })).toBe(state);
});

test('several reinforcements deploy in one order and replay as one deploy command each', () => {
  const before = createInitialState(SCENARIOS[1]!);
  const ids = sortedReserve(before, 1).slice(0, 4).map(u => u.id);
  const after = deployUnits(before, ids, { col: 0, row: 0 });
  expect(after.grid[0]![0]!.units.map(u => u.id)).toEqual(ids.slice(0, 3));
  expect(after.grid[0]![0]!.units.every(u => u.hasMoved && u.hasAttacked)).toBe(true);
  expect(getReserve(after, 1).map(u => u.id)).toContain(ids[3]!);
  expect(forecastMove(before, ids, null, { col: 0, row: 0 })?.notes).toContain('Only 3 of 4 fit here; the rest stay in reserve.');

  const recording = new BattleRecording();
  recording.capture(before, after);
  const replay = recording.export()!;
  expect(replay.commands.map(c => c.command.type)).toEqual(['deploy', 'deploy', 'deploy']);
  expect(stateFingerprint(replayBattle(replay).at(-1)!)).toBe(stateFingerprint(after));
});
