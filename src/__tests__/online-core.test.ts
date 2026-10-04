import { expect, test } from 'bun:test';
import { checkWinCondition, endTurn } from '../actions';
import { computerStep } from '../ai';
import { BattleRecording, stateFingerprint } from '../commands';
import { createDeploymentState, quickDeployment, readyDeployment } from '../deployment';
import { SCENARIOS } from '../types';
import type { GameState, Player } from '../types';
import { applyTurn, battleStart, extractFormation, hashFormation, isFairInitialState, placeFormation, randomSalt, reconstructBattle, seatForTurn, turnCommands, verifyFormation } from '../online-core';
import type { TurnRecord } from '../online-core';

const formationOf = (initial: GameState, player: Player) => extractFormation(quickDeployment({ ...initial, currentPlayer: player }), player);

test('battle start matches the local deployment flow', () => {
  const initial = createDeploymentState(SCENARIOS[1]!);
  let local = quickDeployment(initial);
  local = quickDeployment({ ...readyDeployment(local), phase: 'deployment' });
  local = readyDeployment(local);
  const online = battleStart(initial, formationOf(initial, 1), formationOf(initial, 2));
  expect(online.phase).toBe('playing');
  expect(online.currentPlayer).toBe(1);
  expect(stateFingerprint(online)).toBe(stateFingerprint({ ...local, phase: 'playing' }));
});

test('a sealed formation can be shown again without readying the side', () => {
  const initial = createDeploymentState(SCENARIOS[1]!);
  const red = formationOf(initial, 2);
  const shown = placeFormation({ ...initial, currentPlayer: 2 }, 2, red);
  expect(shown.phase).toBe('deployment');
  expect(shown.deploymentReady ?? []).toEqual([]);
  expect(extractFormation(shown, 2)).toEqual(red);
});

test('formations reject foreign, duplicate, and off-row placements', () => {
  const initial = createDeploymentState(SCENARIOS[0]!);
  const blue = formationOf(initial, 1), red = formationOf(initial, 2);
  expect(() => battleStart(initial, red, red)).toThrow();
  expect(() => battleStart(initial, [...blue, blue[0]!], red)).toThrow();
  expect(() => battleStart(initial, [], red)).toThrow();
  expect(() => battleStart(initial, [{ id: blue[0]!.id, col: 3 }], red)).toThrow();
  expect(() => battleStart(initial, 'nope', red)).toThrow();
});

test('salted commitments bind a formation without revealing it', async () => {
  const formation = formationOf(createDeploymentState(SCENARIOS[0]!), 1);
  const salt = randomSalt(), hash = await hashFormation(formation, salt);
  expect(hash).toMatch(/^[0-9a-f]{64}$/);
  expect(await hashFormation(formation, randomSalt())).not.toBe(hash);
  expect(await verifyFormation(formation, salt, hash)).toBe(true);
  expect(await verifyFormation([{ ...formation[0]!, col: (formation[0]!.col + 1) % 3 }, ...formation.slice(1)], salt, hash)).toBe(false);
  expect(await verifyFormation(formation, 'short', hash)).toBe(false);
});

/** Play a full computer-vs-computer battle, recording one TurnRecord per turn like the client does. */
function playMatch(scenario = SCENARIOS[0]!) {
  const initial = createDeploymentState(scenario);
  const blue = formationOf(initial, 1), red = formationOf(initial, 2);
  let state = battleStart(initial, blue, red);
  const recording = new BattleRecording(), turns: TurnRecord[] = [];
  for (let t = 0; t < 80 && state.phase === 'playing'; t++) {
    const start = recording.commandCount, seat = state.currentPlayer;
    for (let a = 0; a < 40 && state.phase === 'playing'; a++) {
      const step = computerStep(state);
      if (!step) break;
      const winner = checkWinCondition(step.state);
      const next = winner ? { ...step.state, phase: 'game-over' as const, winner } : step.state;
      recording.capture(state, next, step.attackResult); state = next;
    }
    if (state.phase === 'playing') { const next = endTurn(state); recording.capture(state, next); state = next; }
    if (state.phase === 'handoff') { const next = { ...state, phase: 'playing' as const }; recording.capture(state, next); state = next; }
    turns.push({ seat, commands: turnCommands(recording.commandsFrom(start)), fingerprint: stateFingerprint(state) });
  }
  return { initial, blue, red, turns, final: state };
}

test('both clients reconstruct a full match from the turn log', () => {
  const match = playMatch();
  expect(match.final.phase).toBe('game-over');
  expect(match.turns.every((turn, i) => turn.seat === seatForTurn(i))).toBe(true);
  const rebuilt = reconstructBattle(match.initial, match.blue, match.red, match.turns);
  expect(stateFingerprint(rebuilt)).toBe(stateFingerprint(match.final));
});

test('tampered, out-of-turn, and unfinished turns are rejected', () => {
  const { initial, blue, red, turns } = playMatch();
  const start = battleStart(initial, blue, red);
  const first = turns[0]!;
  expect(() => applyTurn(start, { ...first, fingerprint: '00000000' })).toThrow();
  expect(() => applyTurn(start, { ...first, seat: 2 })).toThrow();
  expect(() => applyTurn(start, { ...first, commands: first.commands.slice(0, -1) })).toThrow();
  expect(() => applyTurn(start, { ...first, commands: [...first.commands, { type: 'endTurn' }] })).toThrow();
  expect(() => applyTurn(start, { ...first, commands: [{ type: 'concede' }] })).toThrow();
  expect(() => reconstructBattle(initial, blue, red, [turns[1]!])).toThrow();
});

test('guests only accept the scenario\'s own starting armies', () => {
  const initial = createDeploymentState(SCENARIOS[1]!);
  expect(isFairInitialState(initial, 1)).toBe(true);
  expect(isFairInitialState(initial, 0)).toBe(false);
  const veteran = structuredClone(initial); veteran.p1Reserve[0]!.level = 5;
  expect(isFairInitialState(veteran, 1)).toBe(false);
  const duplicated = structuredClone(initial); (duplicated.p2Reserve[0] as { id: string }).id = duplicated.p1Reserve[0]!.id;
  expect(isFairInitialState(duplicated, 1)).toBe(false);
  expect(isFairInitialState(null, 1)).toBe(false);
});
