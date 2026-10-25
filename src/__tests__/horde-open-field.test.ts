import { expect, test } from 'bun:test';
import { chooseHordeRoute, chooseHordeRoutes, createHordeBattle, hordeArmySummary, startHorde, type HordeRun } from '../horde';
import { loadHordeSave, writeHordeSave, type HordeSave } from '../horde-save';
import { confirmHandoff, endTurn } from '../actions';
import { BattleRecording, replayBattle } from '../commands';
import { quickDeployment, readyDeployment } from '../deployment';
import { seeded } from '../random';
import { OPEN_FIELD_COLS, OPEN_FIELD_ROWS } from '../types';

const openRun = (seed = 7) => startHorde(seeded(seed), { commander: 'drillmaster', seed, openField: true });
const size = (terrain: readonly (readonly unknown[])[]) => [terrain.length, terrain[0]!.length];

function memory() {
  const values = new Map<string, string>();
  return { getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); }, removeItem: (key: string) => { values.delete(key); } };
}

test('an Open Field run fights every battle on the 4×5 field', () => {
  const run = openRun();
  expect(run.openField).toBe(true);
  expect(size(run.plan!.terrain)).toEqual([OPEN_FIELD_ROWS, OPEN_FIELD_COLS]);
  const first = createHordeBattle(run);
  expect(first.openField).toBe(true);
  expect(size(first.grid)).toEqual([OPEN_FIELD_ROWS, OPEN_FIELD_COLS]);
  const later: HordeRun = { ...run, wave: 4 };
  for (const plan of chooseHordeRoutes(later, seeded(3))) {
    expect(size(plan.terrain)).toEqual([OPEN_FIELD_ROWS, OPEN_FIELD_COLS]);
    const state = createHordeBattle(chooseHordeRoute(later, plan));
    expect(state.openField).toBe(true);
    expect(size(state.grid)).toEqual([OPEN_FIELD_ROWS, OPEN_FIELD_COLS]);
  }
  expect(hordeArmySummary(run).upgrades).toContain('Open Field');
});

test('classic runs keep the 3×4 field', () => {
  const run = startHorde(seeded(7), { commander: 'drillmaster', seed: 7 });
  expect(run.openField).toBeUndefined();
  expect(size(run.plan!.terrain)).toEqual([4, 3]);
  expect(createHordeBattle(run).openField).toBeUndefined();
});

test('the Woods Screen digs in across the whole Open Field home row; the War Party fights in frontier woods', () => {
  const run = openRun();
  const plain = Array.from({ length: OPEN_FIELD_ROWS }, () => Array(OPEN_FIELD_COLS).fill('plain'));
  const woods = createHordeBattle(chooseHordeRoute(run, { army: 'woods', terrain: plain }));
  expect(woods.grid[OPEN_FIELD_ROWS - 1]!.every(square => square.terrain === 'woods')).toBe(true);
  expect(woods.grid.slice(0, -1).flat().every(square => square.terrain === 'plain')).toBe(true);
  // Frontier ground is drawn with the route, so look for it among the offered battles.
  for (let seed = 0; seed < 200; seed++) {
    const plan = chooseHordeRoutes({ ...run, wave: 3 }, seeded(seed)).find(p => p.army === 'natives');
    if (!plan) continue;
    expect(plan.terrain.flat().filter(t => t === 'woods').length).toBeGreaterThanOrEqual(3);
    expect(plan.terrain.flat()).not.toContain('farmhouse');
    return;
  }
  throw new Error('no War Party route offered');
});

test('an Open Field Horde battle records and replays', () => {
  let state = createHordeBattle(openRun());
  state = readyDeployment(quickDeployment({ ...state, currentPlayer: 2 }));
  state = readyDeployment(quickDeployment({ ...state, phase: 'deployment' }));
  const start = { ...state, phase: 'playing' as const, currentPlayer: 1 as const };
  const recording = new BattleRecording();
  const handoff = endTurn(start);
  recording.capture(start, handoff);
  recording.capture(handoff, confirmHandoff(handoff));
  expect(() => replayBattle(JSON.parse(JSON.stringify(recording.export())))).not.toThrow();
});

test('saves keep the Open Field and reject it on daily runs or on the wrong-sized ground', () => {
  const storage = memory();
  const save: HordeSave = { version: 1, run: openRun(), stage: 'route', dailyDay: null, boardRun: false,
    difficulty: 'veteran', report: [], summary: '' };
  writeHordeSave(false, save, storage);
  expect(loadHordeSave(false, storage)).toEqual(save);
  writeHordeSave(true, { ...save, dailyDay: '2026-10-24' }, storage);
  expect(loadHordeSave(true, storage)).toBeNull();
  const classicGround = startHorde(seeded(1), { commander: 'drillmaster', seed: 1 }).plan!;
  writeHordeSave(false, { ...save, run: { ...save.run, plan: classicGround } }, storage);
  expect(loadHordeSave(false, storage)).toBeNull();
  writeHordeSave(false, { ...save, run: { ...save.run, openField: undefined } }, storage);
  expect(loadHordeSave(false, storage)).toBeNull();
});
