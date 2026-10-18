import { expect, test } from 'bun:test';
import { computerStep } from '../ai';
import { planComputerStep } from '../ai-client';
import { createBattleState } from '../game-state';
import { SCENARIOS } from '../types';
import type { GameState } from '../types';

test('the worker plans the same order as the main thread', async () => {
  const state = createBattleState(SCENARIOS[1]!);
  for (const level of ['recruit', 'emperor'] as const) expect(await planComputerStep(state, level)).toEqual(computerStep(state, level));
});

test('a planning error fails the order instead of leaving the battle waiting', async () => {
  await expect(planComputerStep({} as GameState, 'veteran')).rejects.toThrow();
  const state = createBattleState(SCENARIOS[0]!);
  expect(await planComputerStep(state, 'veteran')).toEqual(computerStep(state, 'veteran'));
});
