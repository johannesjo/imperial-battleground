import { expect, test } from 'bun:test';
import { applyHordeCard, chooseHordeRoutes, createHordeBattle, startHorde } from '../horde';
import { loadHordeSave, writeHordeSave, type HordeSave } from '../horde-save';
import { createUnit } from '../game-state';
import { quickDeployment, readyDeployment } from '../deployment';
import { confirmHandoff, endTurn } from '../actions';
import { BattleRecording, replayBattle } from '../commands';

function memory() {
  const values = new Map<string, string>();
  return { getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); }, removeItem: (key: string) => { values.delete(key); } };
}
const checkpoint = (extra: Partial<HordeSave> = {}): HordeSave => ({ version: 1,
  run: startHorde(undefined, { commander: 'guard', seed: 12345 }), stage: 'battle', dailyDay: null,
  boardRun: false, difficulty: 'recruit', report: [], summary: '', ...extra });

test('wave, reward and route checkpoints round-trip without losing choices or reports', () => {
  const storage = memory();
  for (const stage of ['battle', 'reward', 'route'] as const) {
    const save = checkpoint({ stage, report: ['Promoted: 1 Veteran'], summary: 'Army healed' });
    expect(writeHordeSave(false, save, storage)).toBe(true);
    const loaded = loadHordeSave(false, storage)!;
    expect(loaded).toEqual(save);
    // The stored army is independent of mutations in the current page.
    save.run.army[0]!.level = 1;
    expect(loaded.run.army[0]!.level).toBe(3);
  }
});

test('Horde and Daily March do not overwrite each other; only explicit clearing removes a checkpoint', () => {
  const storage = memory(), normal = checkpoint(), daily = checkpoint({ dailyDay: '2026-10-09', boardRun: true });
  writeHordeSave(false, normal, storage); writeHordeSave(true, daily, storage);
  expect(loadHordeSave(true, storage)).toEqual(daily);
  expect(loadHordeSave(false, storage)).toEqual(normal);
  writeHordeSave(false, null, storage);
  expect(loadHordeSave(false, storage)).toBeNull();
  expect(loadHordeSave(true, storage)).toEqual(daily);
});

test('restoring ids keeps future recruits distinct, including Guard regiments', () => {
  const storage = memory(), save = checkpoint();
  save.run.army[0] = { ...save.run.army[0]!, id: 'guard-1-cavalry-900000' };
  writeHordeSave(false, save, storage);
  const restored = loadHordeSave(false, storage)!;
  expect(Number(createUnit('cavalry', 1, 2).id.split('-').at(-1))).toBeGreaterThan(900000);
  const upgraded = applyHordeCard(restored.run, 'combined-reinforcements');
  expect(new Set(upgraded.army.map(u => u.id)).size).toBe(upgraded.army.length);
});

test('all commanders and upgraded route checkpoints are loadable', () => {
  const storage = memory();
  for (const commander of ['guard', 'levy', 'gunner', 'cavalry', 'drillmaster'] as const) {
    let run = startHorde(undefined, { commander, seed: 42 });
    run = applyHordeCard(run, 'figures');
    run = { ...run, wave: 3, plan: chooseHordeRoutes({ ...run, wave: 3 }, () => 0.2)[0]! };
    const save = checkpoint({ run, stage: 'route' });
    writeHordeSave(false, save, storage);
    expect(loadHordeSave(false, storage)).toEqual(save);
  }
});

test('damaged, future-version and unavailable storage do not crash the game', () => {
  const storage = memory();
  for (const raw of ['{', '{}', JSON.stringify({ ...checkpoint(), version: 2 }),
    JSON.stringify({ ...checkpoint(), run: { ...checkpoint().run, army: [{}] } }),
    JSON.stringify({ ...checkpoint(), run: { ...checkpoint().run, plan: { army: 'bad' } } })]) {
    storage.setItem('ib-horde-save', raw);
    expect(loadHordeSave(false, storage)).toBeNull();
  }
  const blocked = { getItem: () => { throw Error(); }, setItem: () => { throw Error(); }, removeItem: () => { throw Error(); } };
  expect(loadHordeSave(false, blocked)).toBeNull();
  expect(writeHordeSave(false, checkpoint(), blocked)).toBe(false);
  expect(writeHordeSave(false, null, blocked)).toBe(false);
});

test('autosaves written before the new enemy armies still load and play', () => {
  const storage = memory(), terrain: string[][] = [['plain', 'plain', 'hill'], ['woods', 'plain', 'plain'], ['plain', 'plain', 'woods'], ['hill', 'plain', 'plain']];
  const unit = (id: string, type: string) => ({ id, type, owner: 1, level: 2, maxLevel: 2, experience: 1, powerBonus: 3,
    wounds: 0, hasMoved: false, hasAttacked: false, movedSquares: 0 });
  // Shape of a checkpoint as stored before this change, keys and all.
  const old = { version: 1, stage: 'route', dailyDay: '2026-10-09', boardRun: true, difficulty: 'veteran', report: ['Won'], summary: 'Camp',
    run: { wave: 4, army: [unit('1-infantry-77', 'infantry'), unit('1-cavalry-78', 'cavalry')], commander: 'drillmaster', seed: 99,
      marshals: ['hammer', 'colonel'], lost: 2, buffs: { power: { infantry: 3, cavalry: 0, artillery: 0 }, figures: 0, orders: 0, guard: false },
      plan: { army: 'columns', terrain, forced: true } } };
  storage.setItem('ib-daily-save', JSON.stringify(old));
  const loaded = loadHordeSave(true, storage)!;
  expect(loaded).toEqual(old as unknown as HordeSave);
  const battle = createHordeBattle(loaded.run);
  expect(battle.grid.map(row => row.map(square => square.terrain as string))).toEqual(terrain);
  expect(battle.canister).toBeUndefined();
  expect(battle.openingOrders).toBeUndefined();
});

test('route checkpoints facing each new enemy army round-trip', () => {
  const storage = memory();
  for (const army of ['siege', 'raiders', 'woods'] as const) {
    const run = startHorde(undefined, { commander: 'levy', seed: 7 });
    const save = checkpoint({ run: { ...run, plan: { ...run.plan!, army } }, stage: 'battle' });
    writeHordeSave(false, save, storage);
    expect(loadHordeSave(false, storage)).toEqual(save);
  }
});

test('a Horde run keeps the Marshal opponent it was started against', () => {
  const storage = memory(), save = checkpoint({ difficulty: 'marshal' });
  writeHordeSave(false, save, storage);
  expect(loadHordeSave(false, storage)?.difficulty).toBe('marshal');
});

test('a Horde battle in progress, with a wounded army, is saved as a replay that replays to where it was left', () => {
  const storage = memory();
  const start = startHorde(undefined, { commander: 'drillmaster', seed: 5 });
  const run = { ...start, army: start.army.map((unit, i) => i ? unit : { ...unit, level: 1 }) };
  let state = readyDeployment(quickDeployment({ ...createHordeBattle(run), currentPlayer: 2 }));
  state = confirmHandoff(readyDeployment(quickDeployment({ ...state, phase: 'deployment' })));
  const recording = new BattleRecording(), after = confirmHandoff(endTurn(state));
  recording.capture(state, endTurn(state)); recording.capture(endTurn(state), after);
  const save = checkpoint({ run, battle: { replay: recording.export()!, strongest: null, bestBlue: null } });
  writeHordeSave(false, save, storage);
  const loaded = loadHordeSave(false, storage)!;
  expect(loaded.battle).toBeDefined();
  const frames = replayBattle(loaded.battle!.replay);
  expect(frames.at(-1)!.currentPlayer).toBe(after.currentPlayer);
  expect([...frames[0]!.grid.flat().flatMap(sq => sq.units), ...frames[0]!.p1Reserve].some(unit => unit.owner === 1 && unit.level < unit.maxLevel!)).toBe(true);
  // A battle that can't be resumed is dropped, never the run: it is fought again from the wave's start.
  for (const broken of [{ ...save, stage: 'route' }, { ...save, battle: { ...save.battle, replay: { ...save.battle!.replay, rules: 1 } } }]) {
    storage.setItem('ib-horde-save', JSON.stringify(broken));
    const kept = loadHordeSave(false, storage);
    expect(kept?.battle).toBeUndefined();
    expect(kept?.run).toEqual(save.run);
  }
});

test('route rewards and carried wounds are validated', () => {
  const storage = memory(), run = startHorde(undefined, { commander: 'gunner', seed: 8 });
  const save = checkpoint({ run: { ...run, plan: { ...run.plan!, reward: 'camp' } }, stage: 'battle' });
  writeHordeSave(false, save, storage);
  expect(loadHordeSave(false, storage)).toEqual(save);
  for (const bad of [{ ...save.run, plan: { ...save.run.plan!, reward: 'gold' } },
    { ...save.run, army: save.run.army.map(unit => ({ ...unit, wounds: 40 })) }]) {
    storage.setItem('ib-horde-save', JSON.stringify({ ...save, run: bad }));
    expect(loadHordeSave(false, storage)).toBeNull();
  }
});
