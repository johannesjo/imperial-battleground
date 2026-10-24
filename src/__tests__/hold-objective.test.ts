import { expect, test } from 'bun:test';
import { checkWinCondition, confirmHandoff, endTurn } from '../actions';
import { BattleRecording, replayBattle, stateFingerprint } from '../commands';
import { createInitialState, createUnit } from '../game-state';
import { chooseHordeRoutes, createHordeBattle, startHorde } from '../horde';
import { isFairInitialState } from '../online-core';
import { createDeploymentState } from '../deployment';
import { SCENARIOS, type GameState } from '../types';
import { victoryReason } from '../battle-summary';

const field = (): GameState => ({ ...createInitialState(), phase: 'playing', holdTurns: 5,
  p1Reserve: [createUnit('infantry', 1, 2)], p2Reserve: [createUnit('infantry', 2, 2)] });

test('hold victory comes after the fifth enemy turn, never the fifth blue turn, and replays exactly', () => {
  let state = field();
  const recording = new BattleRecording();
  for (let round = 1; round <= 5; round++) {
    let next = endTurn(state); recording.capture(state, next); state = next;
    expect(state.winner).toBeNull();
    next = confirmHandoff(state); recording.capture(state, next); state = next;
    next = endTurn(state); recording.capture(state, next); state = next;
    if (round < 5) {
      expect(state.winner).toBeNull();
      next = confirmHandoff(state); recording.capture(state, next); state = next;
    }
  }
  expect(state.phase).toBe('game-over');
  expect(state.winner).toBe(1);
  expect(confirmHandoff(state)).toBe(state);
  expect(victoryReason(state)).toContain('held the line through 5 enemy turns');
  expect(stateFingerprint(replayBattle(recording.export()).at(-1)!)).toBe(stateFingerprint(state));
});

test('elimination and flag capture take precedence over the defence timer', () => {
  const start = field();
  expect(checkWinCondition({ ...start, p1Reserve: [] })).toBe(2);
  expect(endTurn({ ...start, p1Reserve: [], turnNumber: 5, currentPlayer: 2 }).winner).toBe(2);
  const grid = structuredClone(start.grid);
  grid[0]![1]!.units.push(createUnit('cavalry', 2, 2));
  expect(checkWinCondition({ ...start, grid })).toBe(2);
  expect(endTurn({ ...start, grid, turnNumber: 5, currentPlayer: 2 }).winner).toBe(2);
  expect(checkWinCondition({ ...start, p2Reserve: [] })).toBe(1);
});

test('defensive routes are optional on waves 3, 6, 9 and never replace marshal battles', () => {
  const run = startHorde(undefined, { commander: 'drillmaster', seed: 42 });
  for (let wave = 1; wave <= 10; wave++) {
    const routes = chooseHordeRoutes({ ...run, wave }, () => 0.2);
    expect(routes[0]!.objective === 'hold').toBe([3, 6, 9].includes(wave));
    expect(routes[1]!.objective).toBeUndefined();
    expect(createHordeBattle({ ...run, wave, plan: routes[0] }).holdTurns).toBe([3, 6, 9].includes(wave) ? 5 : undefined);
  }
});

test('ordinary battles stay untimed, and online armies cannot inject a Horde objective', () => {
  const { holdTurns: _, ...ordinary } = field();
  expect(endTurn({ ...ordinary, currentPlayer: 2, turnNumber: 20 }).winner).toBeNull();
  const initial = createDeploymentState(SCENARIOS[0]!);
  expect(isFairInitialState(initial, 0)).toBe(true);
  expect(isFairInitialState({ ...initial, holdTurns: 5 }, 0)).toBe(false);
});
