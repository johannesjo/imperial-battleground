import { expect, test } from 'bun:test';
import { endTurn } from '../actions';
import { stateFingerprint } from '../commands';
import { quickDeployment } from '../deployment';
import { battleStart, extractFormation, hashFormation, isFairInitialState } from '../online-core';
import { rankedInitialState, refereeTurn, validateRankedReveal } from '../ranked-referee';

test('ranked initial states are generated from the supported scenario only', () => {
  for (let scenario = 0; scenario < 3; scenario++) expect(isFairInitialState(rankedInitialState(scenario), scenario)).toBe(true);
  for (const invalid of [-1, 3, 0.5, '0', null]) expect(() => rankedInitialState(invalid)).toThrow();
});

test('ranked reveal validates commitment and rules even for a correctly hashed illegal army', async () => {
  const initial = rankedInitialState(0);
  const formation = extractFormation(quickDeployment(initial), 1);
  const salt = '1234567890abcdef1234567890abcdef';
  const hash = await hashFormation(formation, salt);
  await validateRankedReveal(initial, 1, formation, salt, hash);
  await expect(validateRankedReveal(initial, 1, formation, salt + 'x', hash)).rejects.toThrow();
  await expect(validateRankedReveal(initial, 2, formation, salt, hash)).rejects.toThrow();
  const duplicates = [formation[0]!, formation[0]!];
  await expect(validateRankedReveal(initial, 1, duplicates, salt, await hashFormation(duplicates, salt))).rejects.toThrow();
});

test('ranked referee reconstructs prior turns and rejects forged, partial and wrong-seat turns', () => {
  const initial = rankedInitialState(0);
  const blue = extractFormation(quickDeployment(initial), 1);
  const red = extractFormation(quickDeployment({ ...initial, currentPlayer: 2 }), 2);
  const state = battleStart(initial, blue, red);
  const next = { ...endTurn(state), phase: 'playing' as const };
  const first = { seat: 1 as const, commands: [{ type: 'endTurn' as const }], fingerprint: stateFingerprint(next) };
  expect(refereeTurn(initial, blue, red, [], first).currentPlayer).toBe(2);
  expect(() => refereeTurn(initial, blue, red, [], { ...first, fingerprint: '00000000' })).toThrow();
  expect(() => refereeTurn(initial, blue, red, [first], first)).toThrow();
  expect(() => refereeTurn(initial, blue, red, [], { ...first, commands: [] })).toThrow();
  expect(() => refereeTurn(initial, blue, red, [], { ...first, commands: [{ type: 'concede' }] })).toThrow();
});
