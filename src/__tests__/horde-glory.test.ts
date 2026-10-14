import { describe, expect, test } from 'bun:test';
import {
  chooseHordeCards, chooseHordeRoutes, createHordeBattle, GLORY_POWER, HOLD_REGIMENTS, HORDE_GLORY, hordeArmySummary, hordeEnemyRegiments,
  MAX_GLORY, startHorde, applyHordeCard, type HordeRun,
} from '../horde';
import { loadHordeSave, writeHordeSave } from '../horde-save';
import { levelRecord, loadHordeRecords, recordHordeRun, saveHordeRecords, unlockedGlory } from '../horde-records';
import { seeded } from '../random';
import { VETERAN_XP } from '../types';

const memory = (entries: Record<string, string> = {}) => {
  const store = new Map(Object.entries(entries));
  return { store, getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };
};

describe('horde route balance', () => {
  test('wave 2 is never a forced march, while later waves still offer them', () => {
    const run = startHorde(undefined, { commander: 'drillmaster', seed: 1 });
    for (let i = 0; i < 40; i++) expect(chooseHordeRoutes({ ...run, wave: 2 }, seeded(i)).some(plan => plan.forced)).toBe(false);
    expect(Array.from({ length: 40 }, (_, i) => chooseHordeRoutes({ ...run, wave: 4 }, seeded(i))).some(plans => plans.some(plan => plan.forced))).toBe(true);
  });

  test('a held line draws one more enemy regiment', () => {
    const run = { ...startHorde(undefined, { commander: 'drillmaster', seed: 1 }), wave: 3 };
    const [hold, other] = chooseHordeRoutes(run, seeded(3));
    expect(hold!.objective).toBe('hold');
    const plain = { ...hold!, objective: undefined };
    expect(hordeEnemyRegiments(run, hold!)).toBe(hordeEnemyRegiments(run, plain) + HOLD_REGIMENTS);
    expect(createHordeBattle({ ...run, plan: hold }).p2Reserve).toHaveLength(hordeEnemyRegiments(run, hold!));
    expect(other!.objective).toBeUndefined();
  });
});

describe('horde glory', () => {
  const base = startHorde(undefined, { commander: 'drillmaster', seed: 9 });
  const at = (glory: number, wave = 4): HordeRun => ({ ...startHorde(undefined, { commander: 'drillmaster', seed: 9, glory }), wave });

  test('each level adds its modifier to those below it', () => {
    expect(HORDE_GLORY).toHaveLength(MAX_GLORY);
    const enemy = (run: HordeRun) => createHordeBattle(run).p2Reserve;
    const plain = enemy({ ...base, wave: 4 });
    expect(enemy(at(1)).map(unit => unit.powerBonus)).toEqual(plain.map(unit => unit.powerBonus! + GLORY_POWER));
    expect(chooseHordeCards({ ...base, wave: 4 }, seeded(1))).toHaveLength(3);
    expect(chooseHordeCards(at(2), seeded(1))).toHaveLength(2);
    expect(chooseHordeRoutes(at(2), seeded(5)).every(plan => plan.forced)).toBe(false);
    expect(chooseHordeRoutes(at(3), seeded(5)).every(plan => plan.forced)).toBe(true);
    // Still no forced march on wave 2.
    expect(chooseHordeRoutes(at(3, 2), seeded(5)).some(plan => plan.forced)).toBe(false);
    expect(enemy(at(4)).map(unit => unit.level)).toEqual(plain.map(unit => Math.min(5, unit.level + 1)));
    expect(enemy(at(4)).some(unit => unit.experience)).toBe(false);
    expect(enemy(at(5)).every(unit => unit.experience === VETERAN_XP)).toBe(true);
  });

  test('glory levels are clamped, and a run without one is unchanged', () => {
    expect(startHorde(undefined, { glory: 99 }).glory).toBe(MAX_GLORY);
    expect(startHorde(undefined, { glory: -2 }).glory).toBeUndefined();
    expect(base.glory).toBeUndefined();
  });

  test('Command Cards deal the same deck when a wave is fought again', () => {
    const run = startHorde(undefined, { commander: 'levy', seed: 4, cards: true });
    expect(run.cards).toBe(true);
    const first = createHordeBattle(run), again = createHordeBattle(run);
    expect(first.cards).toEqual({ seed: again.cards!.seed, drawn: 0 });
    expect(createHordeBattle({ ...run, wave: 2 }).cards!.seed).not.toBe(first.cards!.seed);
    expect(createHordeBattle(base).cards).toBeUndefined();
  });

  test('saves keep glory, cards and retries, and daily saves refuse glory or cards', () => {
    const run = { ...startHorde(undefined, { commander: 'gunner', seed: 2, glory: 3, cards: true }), retries: 2 };
    const save = { version: 1 as const, run, stage: 'battle' as const, dailyDay: null, boardRun: false, difficulty: 'marshal' as const, begun: true, report: [], summary: '' };
    const storage = memory();
    writeHordeSave(false, save, storage);
    expect(loadHordeSave(false, storage)).toMatchObject({ begun: true, run: { glory: 3, cards: true, retries: 2 } });
    writeHordeSave(true, { ...save, dailyDay: '2026-10-14' }, storage);
    expect(loadHordeSave(true, storage)).toBeNull();
    writeHordeSave(false, { ...save, run: { ...run, glory: 9 } }, storage);
    expect(loadHordeSave(false, storage)).toBeNull();
  });
});

describe('horde camp summaries', () => {
  test('the army line counts regiments by type and rank, and lists upgrades', () => {
    const guard = startHorde(undefined, { commander: 'guard', seed: 1 });
    expect(hordeArmySummary(guard)).toEqual({ army: '3 regiments, 7 figures: 1 musketeer · 1 cavalry · 1 gun · 1 Guard · 1 Veteran', upgrades: '' });
    let run = startHorde(undefined, { commander: 'drillmaster', seed: 1, glory: 1, cards: true });
    run = applyHordeCard(applyHordeCard(run, 'artillery-reinforcements'), 'orders');
    expect(hordeArmySummary(run)).toEqual({ army: '5 regiments, 10 figures: 1 musketeer · 1 cavalry · 3 guns',
      upgrades: 'Musketeers +5 · +1 order · Glory 1 · Command Cards' });
  });
});

describe('horde records', () => {
  test('bests and wins are kept per opponent level and commander, and a win unlocks the next glory level', () => {
    const storage = memory();
    let records = loadHordeRecords(storage);
    expect(unlockedGlory(records, 'veteran')).toBe(0);
    let result = recordHordeRun(records, { level: 'veteran', commander: 'levy', cleared: 6 });
    expect(result).toMatchObject({ newBest: true, unlocked: null });
    result = recordHordeRun(result.records, { level: 'veteran', commander: 'levy', cleared: 10 });
    expect(result.unlocked).toBe(1);
    records = result.records;
    expect(levelRecord(records, 'veteran')).toEqual({ best: 10, won: 0, commanders: { levy: { best: 10, wins: 1 } } });
    expect(levelRecord(records, 'marshal').best).toBe(0);
    // Winning at glory 1 unlocks glory 2; winning below it again unlocks nothing.
    expect(recordHordeRun(records, { level: 'veteran', commander: 'guard', cleared: 10, glory: 1 }).unlocked).toBe(2);
    expect(recordHordeRun(records, { level: 'veteran', commander: 'guard', cleared: 10 }).unlocked).toBeNull();
    const top = recordHordeRun({ ...records, levels: { veteran: { ...levelRecord(records, 'veteran'), won: MAX_GLORY } } }, { level: 'veteran', cleared: 10, glory: MAX_GLORY });
    expect(unlockedGlory(top.records, 'veteran')).toBe(MAX_GLORY);
    saveHordeRecords({ ...records, glory: 1 }, storage);
    expect(loadHordeRecords(storage)).toEqual({ ...records, glory: 1 });
  });

  test('the old single best becomes the Veteran best, and damaged records are ignored', () => {
    expect(levelRecord(loadHordeRecords(memory({ 'ib-horde-best': '7' })), 'veteran')).toEqual({ best: 7, won: -1, commanders: {} });
    expect(unlockedGlory(loadHordeRecords(memory({ 'ib-horde-best': '10' })), 'veteran')).toBe(1);
    expect(loadHordeRecords(memory({ 'ib-horde-records': '{"levels":{"veteran":{"best":"x","won":40,"commanders":{"levy":{"best":3,"wins":-1}}}},"glory":9}' })))
      .toEqual({ levels: { veteran: { best: 0, won: -1, commanders: { levy: { best: 3, wins: 0 } } } }, glory: 0 });
    expect(loadHordeRecords(memory({ 'ib-horde-records': 'not json' }))).toEqual({ levels: {}, glory: 0 });
  });
});
