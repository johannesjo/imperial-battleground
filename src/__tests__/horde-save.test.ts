import { expect, test } from 'bun:test';
import { applyHordeCard, chooseHordeRoutes, startHorde } from '../horde';
import { loadHordeSave, writeHordeSave, type HordeSave } from '../horde-save';
import { createUnit } from '../game-state';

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

test('a Horde run keeps the Marshal opponent it was started against', () => {
  const storage = memory(), save = checkpoint({ difficulty: 'marshal' });
  writeHordeSave(false, save, storage);
  expect(loadHordeSave(false, storage)?.difficulty).toBe('marshal');
});
