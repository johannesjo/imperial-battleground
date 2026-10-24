import { expect, test } from 'bun:test';
import { createHordeBattle, startHorde } from '../horde';
import { NO_STATS, statTiles, tallyBattle } from '../horde-stats';
import { placeDeployment } from '../deployment';
import { loadHordeSave, writeHordeSave, type HordeSave } from '../horde-save';
import type { GameState, GridRow } from '../types';

/** A won battle: red's reserve wiped out, blue's first regiment on red's flag with one figure lost, on turn 4. */
function flagVictory(opening: GameState): GameState {
  const blue = opening.p1Reserve[0]!;
  const placed = placeDeployment(opening, blue.id, { col: 1, row: 0 });
  const grid = placed.grid.map((row, r) => row.map((square, c) => ({ ...square,
    units: r === 0 && c === 1 ? [] : r === 3 && c === 1 ? [{ ...blue, level: blue.level - 1 }] : square.units }))) as unknown as GridRow[];
  return { ...placed, grid: grid as GameState['grid'], p2Reserve: [], phase: 'game-over', winner: 1, turnNumber: 4 };
}

test('a battle adds the enemy destroyed, blue losses, turns, flags and blue\'s best assault', () => {
  const run = startHorde(undefined, { commander: 'guard', seed: 7 }), opening = createHordeBattle(run);
  const red = opening.p2Reserve, final = flagVictory(opening);
  const first = tallyBattle(run, opening, final, { player: 1, turn: 2, target: 'B4', damage: 6, casualties: 2 });
  expect(first).toEqual({ battles: 1, turns: 4, routed: red.length, felled: red.reduce((n, u) => n + u.level, 0), bled: 1,
    flags: 1, marshals: 0, bestHit: 6, bestWave: 1 });
  // A red assault never counts as blue's best, and a weaker blue one keeps the earlier record.
  const second = tallyBattle({ ...run, wave: 2, stats: first }, opening, final, { player: 2, turn: 1, target: 'B1', damage: 9, casualties: 3 });
  expect(second).toMatchObject({ battles: 2, turns: 8, flags: 2, bestHit: 6, bestWave: 1 });
});

test('a held line counts its enemy turns, not the turn counter that ends it', () => {
  const run = startHorde(undefined, { commander: 'guard', seed: 7 }), opening = { ...createHordeBattle(run), holdTurns: 5 };
  expect(tallyBattle(run, opening, { ...flagVictory(opening), turnNumber: 6 }, null).turns).toBe(5);
  expect(tallyBattle(run, opening, { ...flagVictory(opening), turnNumber: 3 }, null).turns).toBe(3);
});

test('a marshal counts only when beaten, and a battle still in deployment adds nothing', () => {
  const run = { ...startHorde(undefined, { commander: 'guard', seed: 7 }), wave: 5 }, opening = createHordeBattle(run);
  expect(tallyBattle(run, opening, flagVictory(opening), null).marshals).toBe(1);
  expect(tallyBattle(run, opening, { ...flagVictory(opening), winner: 2 }, null)).toMatchObject({ marshals: 0, flags: 0, battles: 1 });
  expect(tallyBattle(run, opening, opening, null)).toBe(NO_STATS);
});

test('tiles lead with the enemy routed and skip records the run never set', () => {
  const tiles = statTiles({ ...NO_STATS, battles: 3, turns: 17, routed: 9, felled: 25, bled: 10 });
  expect(tiles.map(t => t.label)).toEqual(['Regiments routed', 'Figures felled', 'Exchange', 'Turns fought']);
  expect(tiles[2]).toEqual({ value: '2.5:1', label: 'Exchange', note: '10 lost' });
  expect(statTiles({ ...NO_STATS, battles: 1, turns: 1, routed: 1, felled: 1, flags: 1, marshals: 1, bestHit: 4, bestWave: 1 }).map(t => t.label))
    .toEqual(['Regiment routed', 'Figure felled', 'Exchange', 'Best assault', 'Turn fought', 'Flag taken', 'Marshal beaten']);
  expect(statTiles({ ...NO_STATS, battles: 1, felled: 4 })[2]!.value).toBe('Flawless');
});

test('stats survive the autosave, and damaged stats are dropped without losing the run', () => {
  const values = new Map<string, string>();
  const storage = { getItem: (k: string) => values.get(k) ?? null, setItem: (k: string, v: string) => { values.set(k, v); }, removeItem: (k: string) => { values.delete(k); } };
  const run = { ...startHorde(undefined, { commander: 'guard', seed: 7 }), stats: { ...NO_STATS, battles: 2, routed: 5 } };
  const save: HordeSave = { version: 1, run, stage: 'reward', dailyDay: null, boardRun: false, difficulty: 'recruit', report: [], summary: '' };
  writeHordeSave(false, save, storage);
  expect(loadHordeSave(false, storage)?.run.stats).toEqual(run.stats);
  writeHordeSave(false, { ...save, run: { ...run, stats: { ...run.stats, routed: -1 } } }, storage);
  const loaded = loadHordeSave(false, storage)!;
  expect(loaded.run.stats).toBeUndefined();
  expect(loaded.run.army).toEqual(run.army);
});

test('an Open Field battle counts the flag on its own home row, not the classic one', () => {
  const run = startHorde(undefined, { commander: 'guard', seed: 7, openField: true }), opening = createHordeBattle(run);
  const blue = opening.p1Reserve[0]!;
  const on = (col: number, row: number): GameState => ({ ...opening, p2Reserve: [], phase: 'game-over', winner: 1, turnNumber: 4,
    grid: opening.grid.map((cells, r) => cells.map((square, c) => ({ ...square, units: r === row && c === col ? [blue] : [] }))) as unknown as GameState['grid'] });
  expect(tallyBattle(run, opening, on(2, 4), null).flags).toBe(1);
  // B4 is midfield on the 5×5 board.
  expect(tallyBattle(run, opening, on(1, 3), null).flags).toBe(0);
});
