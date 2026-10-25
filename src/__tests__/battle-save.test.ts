import { describe, expect, test } from 'bun:test';
import { attackSquare, confirmHandoff, endTurn, moveUnit } from '../actions';
import { battleReplay, battleSaveSummary, loadBattleSave, writeBattleSave, type BattleSave } from '../battle-save';
import { BattleRecording, stateFingerprint } from '../commands';
import { createInitialState, createUnit } from '../game-state';
import type { GameState, GridRow, Unit } from '../types';

function memory() {
  const items = new Map<string, string>();
  return { getItem: (k: string) => items.get(k) ?? null, setItem: (k: string, v: string) => void items.set(k, v), removeItem: (k: string) => void items.delete(k), items };
}
function field(placements: Array<[number, number, Unit]>): GameState {
  const state = createInitialState();
  return { ...state, phase: 'playing' as const, grid: state.grid.map((row, r) => row.map((sq, c) => ({ ...sq,
    units: placements.filter(([col, rr]) => col === c && rr === r).map(([, , u]) => u) }))) as unknown as GridRow[] };
}
const save = (state: GameState, recording: BattleRecording, mode: BattleSave['mode'] = 'solo'): BattleSave => ({
  version: 1, mode, difficulty: 'marshal', turn: state.turnNumber, replay: battleReplay(recording.export(), state)!, strongest: null, bestBlue: null });

describe('saved battles', () => {
  const blue = createUnit('infantry', 1, 4), red = createUnit('infantry', 2, 4), cavalry = createUnit('cavalry', 1, 3);
  const opening = field([[0, 1, blue], [0, 2, red], [2, 0, cavalry]]);

  test('resume at the exact position, with the recording carrying on', () => {
    const recording = new BattleRecording();
    const attack = attackSquare(opening, [{ col: 0, row: 1 }], { col: 0, row: 2 });
    recording.capture(opening, attack.state, attack.attackResult);
    const moved = moveUnit(attack.state, cavalry.id, { col: 2, row: 0 }, { col: 2, row: 1 });
    recording.capture(attack.state, moved);
    const ended = endTurn(moved);
    recording.capture(moved, ended);
    const storage = memory();
    expect(writeBattleSave(save(ended, recording, 'local'), storage)).toBe(true);

    const resumed = loadBattleSave(storage)!;
    expect(resumed.save.mode).toBe('local');
    expect(stateFingerprint(resumed.frames.at(-1)!)).toBe(stateFingerprint(ended));
    expect(resumed.frames.at(-1)!.phase).toBe('handoff');
    expect(stateFingerprint(resumed.frames[0]!)).toBe(stateFingerprint(opening));

    const restored = new BattleRecording();
    restored.restore(resumed.save.replay, resumed.frames);
    const next = confirmHandoff(resumed.frames.at(-1)!);
    restored.capture(resumed.frames.at(-1)!, next);
    expect(restored.commandCount).toBe(4);
    expect(restored.export()!.final).toBe(stateFingerprint(next));
  });

  test('a battle with no orders yet is saved from its position', () => {
    const storage = memory();
    writeBattleSave(save(opening, new BattleRecording()), storage);
    const resumed = loadBattleSave(storage)!;
    expect(stateFingerprint(resumed.frames.at(-1)!)).toBe(stateFingerprint(opening));
    const restored = new BattleRecording();
    restored.restore(resumed.save.replay, resumed.frames);
    expect(restored.hasCommands).toBe(false);
    expect(battleSaveSummary(storage)).toEqual({ mode: 'solo', difficulty: 'marshal', turn: 1 });
  });

  test('a battle that dealt Command Cards, since removed, is not resumed', () => {
    const storage = memory();
    const old = save(opening, new BattleRecording());
    const cards = { seed: 7, drawn: 5, hands: { 1: ['volley', 'rally', 'orders'], 2: ['feint', 'march'] } };
    writeBattleSave({ ...old, replay: { ...old.replay, initial: { ...old.replay.initial, cards } as GameState } }, storage);
    expect(loadBattleSave(storage)).toBeNull();
  });

  test('Pass & Play saved on its first handoff resumes on the handoff screen', () => {
    const handoff: GameState = { ...opening, phase: 'handoff' };
    const replay = battleReplay(null, handoff)!;
    const storage = memory();
    writeBattleSave({ version: 1, mode: 'local', difficulty: 'veteran', turn: 1, replay, handoff: true, strongest: null, bestBlue: null }, storage);
    const resumed = loadBattleSave(storage)!;
    expect(resumed.frames).toHaveLength(1);
    expect(resumed.frames[0]!.phase).toBe('handoff');
    expect(stateFingerprint(confirmHandoff(resumed.frames[0]!))).toBe(stateFingerprint(opening));
  });

  test('a save from other rules shows no Resume card', () => {
    const storage = memory();
    const good = save(opening, new BattleRecording());
    storage.setItem('ib-battle-save', JSON.stringify({ ...good, replay: { ...good.replay, rules: good.replay.rules + 1 } }));
    expect(battleSaveSummary(storage)).toBeNull();
    expect(loadBattleSave(storage)).toBeNull();
  });

  test('a save that cannot be written does not leave an older one behind', () => {
    const storage = memory();
    writeBattleSave(save(opening, new BattleRecording()), storage);
    const full = { ...storage, setItem: () => { throw new Error('QuotaExceededError'); } };
    expect(writeBattleSave(save(opening, new BattleRecording()), full)).toBe(false);
    expect(storage.items.size).toBe(0);
  });

  test('nothing to save during deployment', () => {
    expect(battleReplay(null, { ...opening, phase: 'deployment' })).toBeNull();
  });

  test('damaged or tampered saves are rejected whole', () => {
    const recording = new BattleRecording();
    const attack = attackSquare(opening, [{ col: 0, row: 1 }], { col: 0, row: 2 });
    recording.capture(opening, attack.state, attack.attackResult);
    const good = save(attack.state, recording);
    const storage = memory();
    for (const bad of ['not json', JSON.stringify({ ...good, version: 2 }), JSON.stringify({ ...good, difficulty: 'god' }),
      JSON.stringify({ ...good, replay: { ...good.replay, final: '00000000' } }),
      JSON.stringify({ ...good, replay: { ...good.replay, rules: 999 } })]) {
      storage.setItem('ib-battle-save', bad);
      expect(loadBattleSave(storage)).toBeNull();
    }
    expect(loadBattleSave(memory())).toBeNull();
  });

  test('clearing removes the save', () => {
    const storage = memory();
    writeBattleSave(save(opening, new BattleRecording()), storage);
    writeBattleSave(null, storage);
    expect(storage.items.size).toBe(0);
    expect(battleSaveSummary(storage)).toBeNull();
  });
});
