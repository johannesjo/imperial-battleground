import { expect, test } from 'bun:test';
import { computerStep } from '../ai';
import { planComputerStep } from '../ai-client';
import { createBattleState } from '../game-state';
import { SCENARIOS } from '../types';

test('the worker plans the same order as the main thread', async () => {
  const state = createBattleState(SCENARIOS[1]!);
  for (const level of ['recruit', 'emperor'] as const) expect(await planComputerStep(state, level)).toEqual(computerStep(state, level));
});
