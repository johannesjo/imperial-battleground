import { expect, test } from 'bun:test';
import { rankedBotDeployment, rankedBotTurn, rankedInitialState, refereeTurn, validateRankedReveal } from '../ranked-referee';
import { battleStart, reconstructBattle, verifyFormation } from '../online-core';
import type { TurnRecord } from '../online-core';
import { SCENARIOS } from '../types';

const seed = (digit: string) => `${'ab'.repeat(16)}${digit}${'0'.repeat(31)}`;

test('AI deployment is a legal, committed formation fixed by the seed', async () => {
  for (const scenario of SCENARIOS.keys()) {
    const initial = rankedInitialState(scenario);
    for (const seat of [1, 2] as const) {
      const plain = await rankedBotDeployment(initial, seat, seed('0'));
      const mirrored = await rankedBotDeployment(initial, seat, seed('1'));
      expect(await rankedBotDeployment(initial, seat, seed('0'))).toEqual(plain);
      expect(mirrored.formation).toEqual(plain.formation.map(({ id, col }) => ({ id, col: 2 - col })));
      expect(await verifyFormation(plain.formation, plain.salt, plain.commitHash)).toBe(true);
      await validateRankedReveal(initial, seat, mirrored.formation, mirrored.salt, mirrored.commitHash);
    }
  }
  await expect(rankedBotDeployment(rankedInitialState(0), 2, 'short')).rejects.toThrow();
});

test('AI turns are accepted by the referee through to the end of a battle', async () => {
  for (const scenario of SCENARIOS.keys()) {
    const initial = rankedInitialState(scenario);
    const blue = (await rankedBotDeployment(initial, 1, seed('0'))).formation;
    const red = (await rankedBotDeployment(initial, 2, seed('1'))).formation;
    let state = battleStart(initial, blue, red);
    const turns: TurnRecord[] = [];
    // A recruit against a veteran, so battles end within the limit.
    while (state.phase === 'playing' && turns.length < 80) {
      const turn = rankedBotTurn(state, state.currentPlayer === 1 ? 'recruit' : 'veteran', seed(String(scenario)));
      expect(turn.seat).toBe(state.currentPlayer);
      state = refereeTurn(initial, blue, red, turns, turn);
      turns.push(turn);
    }
    expect(reconstructBattle(initial, blue, red, turns)).toEqual(state);
    expect(state.phase === 'game-over' || turns.length === 80).toBe(true);
  }
});

test('AI turns vary with the battle secret, but a retry plays the same turn', async () => {
  const initial = rankedInitialState(1);
  const blue = (await rankedBotDeployment(initial, 1, seed('0'))).formation;
  const red = (await rankedBotDeployment(initial, 2, seed('0'))).formation;
  // The same formations each time: only the AI's own choices can differ.
  const battle = (secret: string) => {
    let state = battleStart(initial, blue, red);
    const turns: TurnRecord[] = [];
    while (state.phase === 'playing' && turns.length < 12) {
      const turn = rankedBotTurn(state, 'veteran', secret);
      state = refereeTurn(initial, blue, red, turns, turn);
      turns.push(turn);
    }
    return JSON.stringify(turns);
  };
  const secrets = ['1', '2', '3', '4'].map(digit => `${'ab'.repeat(16)}0${digit.repeat(31)}`);
  expect(battle(secrets[0]!)).toBe(battle(secrets[0]!));
  expect(new Set(secrets.map(battle)).size).toBeGreaterThan(1);
  // The revealed salt alone is not enough to play.
  expect(() => rankedBotTurn(battleStart(initial, blue, red), 'veteran', 'ab'.repeat(16) + '0')).toThrow();
});
