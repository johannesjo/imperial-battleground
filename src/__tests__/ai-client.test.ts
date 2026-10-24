import { expect, test } from 'bun:test';
import { computerStep } from '../ai';
import { planComputerStep } from '../ai-client';
import { overwatchVolley } from '../actions';
import { createBattleState, createInitialState, createUnit } from '../game-state';
import { SCENARIOS } from '../types';
import type { GameState, Unit } from '../types';

test('the worker plans the same order as the main thread', async () => {
  const state = createBattleState(SCENARIOS[1]!);
  for (const level of ['recruit', 'emperor'] as const) expect(await planComputerStep(state, level)).toEqual(computerStep(state, level));
});

test('a planning error fails the order instead of leaving the battle waiting', async () => {
  await expect(planComputerStep({} as GameState, 'veteran')).rejects.toThrow();
  const state = createBattleState(SCENARIOS[0]!);
  expect(await planComputerStep(state, 'veteran')).toEqual(computerStep(state, 'veteran'));
});

test('a Stand to volley the computer\'s move sets off survives the trip back from the worker', async () => {
  const base = createInitialState(undefined, true);
  // Red's only order is to deploy a reinforcement, onto a home row covered by Blue musketeers standing to.
  const place: Array<[number, number, Unit]> = [0, 1, 2, 3, 4].map(col => [col, 3, { ...createUnit('infantry', 1, 1), alert: true }]);
  const state: GameState = { ...base, phase: 'playing', currentPlayer: 2, actionPoints: 0, maxActionPoints: 2, p2Reserve: [createUnit('infantry', 2, 2)],
    grid: base.grid.map((row, r) => row.map((sq, c) => ({ ...sq, units: place.filter(([col, rr]) => col === c && rr === r).map(([, , u]) => u) }))) };
  const here = computerStep(state, 'veteran')!;
  const volley = overwatchVolley(here.state);
  expect(volley).toBeDefined();
  const step = await planComputerStep(state, 'veteran');
  expect(overwatchVolley(step!.state)).toBeUndefined(); // Posting copies the state, so the side table can't hold it...
  expect(step!.volley).toEqual(volley); // ...but the step carries it.
});
