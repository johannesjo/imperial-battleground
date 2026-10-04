import { expect, test } from 'bun:test';
import { BattleRecording, applyBattleCommand, commandEnvelope, replayBattle, stateFingerprint } from '../commands';
import { createBattleState } from '../game-state';
import { checkWinCondition, confirmHandoff, endTurn } from '../actions';
import { computerStep } from '../ai';
import { RULES_VERSION, SCENARIOS } from '../types';
import { createDeploymentState, quickDeployment, readyDeployment } from '../deployment';

const start = () => createBattleState(SCENARIOS[0]!);

test('command authority rejects stale, duplicate, malformed, and out-of-turn orders', () => {
  const state = start(), command = commandEnvelope(state, 0, { type: 'endTurn' });
  const original = JSON.stringify(state);
  for (const invalid of [null, {}, { ...command, sequence: 1 }, { ...command, player: 2 },
    { ...command, turn: 99 }, { ...command, before: '00000000' }, { ...command, command: { type: 'teleport' } },
    { ...command, command: { type: 'move', ids: ['x'], from: { col: -1, row: 0 }, to: { col: 0, row: 0 } } }]) {
    expect(() => applyBattleCommand(state, invalid, 0)).toThrow();
  }
  const next = applyBattleCommand(state, command, 0).state;
  expect(next.phase).toBe('handoff');
  expect(() => applyBattleCommand(next, command, 1)).toThrow();
  expect(() => applyBattleCommand(next, commandEnvelope(next, 1, { type: 'endTurn' }), 1)).toThrow();
  expect(applyBattleCommand(next, commandEnvelope(next, 1, { type: 'continue' }), 1).state.phase).toBe('playing');
  expect(JSON.stringify(state)).toBe(original);
});

test('orders cannot move enemy troops, duplicate regiments, or spend unavailable attacks', () => {
  const state = start(), own = state.grid[0]![0]!.units[0]!, enemy = state.grid[3]![2]!.units[0]!;
  for (const command of [
    { type: 'move' as const, ids: [enemy.id], from: { col: 2, row: 3 }, to: { col: 2, row: 2 } },
    { type: 'move' as const, ids: [own.id, own.id], from: { col: 0, row: 0 }, to: { col: 0, row: 1 } },
    { type: 'attack' as const, ids: [enemy.id], target: { col: 0, row: 0 } },
    { type: 'attack' as const, ids: [own.id], target: { col: 2, row: 3 } },
  ]) expect(() => applyBattleCommand(state, commandEnvelope(state, 0, command), 0)).toThrow();
  const noOrders = { ...state, actionPoints: 0 };
  const gun = state.grid.flat().flatMap(sq => sq.units).find(u => u.owner === 1 && u.type === 'artillery')!;
  expect(() => applyBattleCommand(noOrders, commandEnvelope(noOrders, 0,
    { type: 'attack', ids: [gun.id], target: { col: 1, row: 3 } }), 0)).toThrow();
});

test.each([...SCENARIOS])('both clients reconstruct every order of $name identically', scenario => {
  let state = quickDeployment(createDeploymentState(scenario));
  state = quickDeployment({ ...readyDeployment(state), phase: 'deployment' });
  state = confirmHandoff(readyDeployment(state));
  const recording = new BattleRecording();
  for (let turn = 0; turn < 40 && !checkWinCondition(state); turn++) {
    let actions = 0;
    while (actions++ < 40 && !checkWinCondition(state)) {
      const step = computerStep(state);
      if (!step) break;
      const winner = checkWinCondition(step.state);
      const next = winner ? { ...step.state, phase: 'game-over' as const, winner } : step.state;
      recording.capture(state, next, step.attackResult); state = next;
    }
    expect(actions).toBeLessThan(40);
    if (!checkWinCondition(state)) {
      let next = endTurn(state); recording.capture(state, next); state = next;
      next = confirmHandoff(state); recording.capture(state, next); state = next;
    }
  }
  expect(checkWinCondition(state)).not.toBeNull();
  const replay = recording.export()!;
  const serialized = JSON.stringify(replay);
  const first = replayBattle(JSON.parse(serialized)), second = replayBattle(JSON.parse(serialized));
  expect(first.map(stateFingerprint)).toEqual(second.map(stateFingerprint));
  expect(stateFingerprint(first.at(-1)!)).toBe(stateFingerprint(state));
  expect(() => replayBattle({ ...replay, final: '00000000' })).toThrow();
  expect(() => replayBattle({ ...replay, commands: [...replay.commands, replay.commands[0]] })).toThrow();
  expect(() => replayBattle({ ...replay, initial: { ...replay.initial, currentPlayer: '1' } })).toThrow();
  // Replays carry their rules version; other versions are refused with a clear reason.
  expect(replay).toMatchObject({ version: 2, rules: RULES_VERSION });
  expect(() => replayBattle({ ...replay, rules: undefined })).toThrow('Invalid replay');
  expect(() => replayBattle({ ...replay, rules: RULES_VERSION - 1 })).toThrow('made with an older version of the game and can\'t be played back');
  // Version 1 files predate the field and were made under rules 1.
  if (Number(RULES_VERSION) === 1) expect(replayBattle({ ...replay, version: 1, rules: undefined })).toHaveLength(replay.commands.length + 1);
  else expect(() => replayBattle({ ...replay, version: 1, rules: undefined })).toThrow('older version');
  expect(() => replayBattle({ ...replay, rules: RULES_VERSION + 1 })).toThrow('newer version of the game. Reload the page or update the app');
});

test('undo removes the abandoned order from the replay before recording a new branch', () => {
  const before = start(), unit = before.grid[0]![0]!.units[0]!;
  const next = applyBattleCommand(before, commandEnvelope(before, 0,
    { type: 'move', ids: [unit.id], from: { col: 0, row: 0 }, to: { col: 0, row: 1 } }), 0).state;
  const recording = new BattleRecording(); recording.capture(before, next); recording.rewind(before);
  const resigned = applyBattleCommand(before, commandEnvelope(before, 0, { type: 'concede' }), 0).state;
  recording.capture(before, resigned);
  expect(recording.export()!.commands).toHaveLength(1);
  expect(replayBattle(recording.export()).at(-1)!.winner).toBe(2);
  expect(() => applyBattleCommand(resigned, commandEnvelope(resigned, 1, { type: 'endTurn' }), 1)).toThrow();
});

 test('replay snapshots reject array-valued unit types and terrain names', () => {
  for (const field of ['type', 'terrain']) {
    const initial = JSON.parse(JSON.stringify(start()));
    if (field === 'type') initial.grid[0][0].units[0].type = ['infantry'];
    else initial.grid[0][0].terrain = ['hill'];
    expect(() => replayBattle({ version: 2, rules: RULES_VERSION, initial, commands: [], final: stateFingerprint(initial) })).toThrow();
  }
});

test('horde attributes survive replay and changes to training invalidate the fingerprint', () => {
  const state = start();
  const unit = state.grid[0]![0]!.units[0]!;
  Object.assign(unit, { experience: 6, maxLevel: unit.level, powerBonus: 6, wounds: 55 }); // Elite figures have 60 health.
  const next = applyBattleCommand(state, commandEnvelope(state, 0, { type: 'concede' }), 0).state;
  const recording = new BattleRecording(); recording.capture(state, next);
  const replay = recording.export()!;
  expect(stateFingerprint(replayBattle(JSON.parse(JSON.stringify(replay))).at(-1)!)).toBe(stateFingerprint(next));
  const altered = structuredClone(replay);
  altered.initial.grid[0]![0]!.units[0]!.powerBonus = 8;
  expect(() => replayBattle(altered)).toThrow();
  const malformed = structuredClone(replay);
  malformed.initial.grid[0]![0]!.units[0]!.experience = -1;
  expect(() => replayBattle(malformed)).toThrow();
  const veteran = structuredClone(replay); // Veteran figures have 45 health, so 45 wounds would be a lost figure.
  Object.assign(veteran.initial.grid[0]![0]!.units[0]!, { experience: 2, powerBonus: 0, wounds: 45 });
  expect(() => replayBattle(veteran)).toThrow('Invalid');
});
