import { describe, expect, test } from 'bun:test';
import { attackSquare, confirmHandoff, endTurn, moveUnit, overwatchVolley } from '../actions';
import { BattleRecording, replayBattle, stateFingerprint } from '../commands';
import { forecastAttack } from '../forecast';
import { attackRestriction, blockedMoveFeedback, selectionFeedback } from '../feedback';
import { createInitialState, createUnit } from '../game-state';
import { chooseHordeRoutes, createHordeBattle, hordeRandom, startHorde, WEATHER_CHANCE } from '../horde';
import { loadHordeSave, writeHordeSave, type HordeSave } from '../horde-save';
import { isFairInitialState } from '../online-core';
import { createDeploymentState, quickDeployment, readyDeployment } from '../deployment';
import { hash } from '../render/weather';
import { getValidAttacks, getValidGroupMoves, getValidMoves } from '../rules';
import { BASE_POWER, FARMHOUSE_COVER, MIN_POWER, OVERWATCH_POWER, RAIN_MUSKET_PENALTY, RETURN_FIRE_POWER, RULES_VERSION, SCENARIOS, WEATHERS } from '../types';
import type { GameState, GridRow, Square, Unit, Weather } from '../types';

function field(placements: Array<[number, number, Unit]>, weather?: Weather, terrain: Array<[number, number, Square['terrain']]> = []): GameState {
  const state = createInitialState();
  return { ...state, phase: 'playing', currentPlayer: 1, actionPoints: 2, maxActionPoints: 2, p1Reserve: [], p2Reserve: [],
    ...weather ? { weather } : {},
    grid: state.grid.map((row, r) => row.map((sq, c) => ({ ...sq, terrain: terrain.find(([col, rr]) => col === c && rr === r)?.[2],
      units: placements.filter(([col, rr]) => col === c && rr === r).map(([, , u]) => u) })) as unknown as GridRow) };
}
const far = (moves: { col: number; row: number }[], from: { col: number; row: number }) =>
  moves.filter(m => Math.abs(m.col - from.col) + Math.abs(m.row - from.row) > 1);

describe('fog', () => {
  test('guns fire only at the next tile in their column', () => {
    const guns = createUnit('artillery', 1, 2), near = createUnit('infantry', 2, 2), distant = createUnit('infantry', 2, 2);
    const placements: Array<[number, number, Unit]> = [[1, 0, guns], [1, 1, near], [1, 3, distant]];
    expect(getValidAttacks(field(placements), { col: 1, row: 0 })).toHaveLength(2);
    const foggy = field(placements, 'fog');
    expect(getValidAttacks(foggy, { col: 1, row: 0 })).toEqual([{ col: 1, row: 1 }]);
    expect(attackSquare(foggy, [{ col: 1, row: 0 }], { col: 1, row: 3 }).attackResult.attackerIds).toEqual([]);
    // Asked why the guns sit out, the answer names the fog.
    expect(attackRestriction(guns, { col: 1, row: 0 }, { col: 1, row: 3 }, foggy)).toContain('Fog');
    expect(attackRestriction(guns, { col: 1, row: 0 }, { col: 1, row: 3 }, field(placements))).toBeNull();
  });
});

describe('mud', () => {
  test('cavalry and warriors move only one tile, and can still charge after it', () => {
    for (const type of ['cavalry', 'warriors'] as const) {
      const rider = createUnit(type, 1, 2), from = { col: 1, row: 0 };
      expect(far(getValidMoves(field([[1, 0, rider]]), rider, from), from).length).toBeGreaterThan(0);
      const muddy = field([[1, 0, rider]], 'mud');
      expect(getValidMoves(muddy, rider, from)).toHaveLength(3);
      expect(far(getValidMoves(muddy, rider, from), from)).toEqual([]);
    }
    const riders = createUnit('cavalry', 1, 2), enemy = createUnit('infantry', 2, 3);
    const moved = moveUnit(field([[1, 0, riders], [1, 2, enemy]], 'mud'), riders.id, { col: 1, row: 0 }, { col: 1, row: 1 });
    expect(getValidAttacks(moved, { col: 1, row: 1 }, riders.id)).toEqual([{ col: 1, row: 2 }]);
  });

  test('a cavalry formation in mud also moves only one tile, and a tap two tiles off says why', () => {
    const a = createUnit('cavalry', 1, 2), b = createUnit('cavalry', 1, 2), from = { col: 1, row: 0 };
    expect(far(getValidGroupMoves(field([[1, 0, a], [1, 0, b]]), [a, b], from), from).length).toBeGreaterThan(0);
    const muddy = field([[1, 0, a], [1, 0, b]], 'mud');
    expect(getValidGroupMoves(muddy, [a, b], from)).toHaveLength(3);
    expect(far(getValidGroupMoves(muddy, [a, b], from), from)).toEqual([]);
    expect(blockedMoveFeedback(muddy, a, from, { col: 1, row: 2 }).summary).toBe('Mud: cavalry move only one tile.');
  });

  test('a selected rider in mud leads with the rule', () => {
    const rider = createUnit('cavalry', 1, 2), foot = createUnit('infantry', 1, 2);
    const muddy = field([[1, 0, rider], [0, 0, foot]], 'mud');
    expect(selectionFeedback(muddy, [rider], [{ col: 1, row: 0 }]).summary).toStartWith('Mud: cavalry & warriors move 1 tile.');
    // Musketeers are not hampered by mud, so they are not told about it.
    expect(selectionFeedback(muddy, [foot], [{ col: 0, row: 0 }]).summary).not.toContain('Mud');
  });
});

describe('rain', () => {
  test('musketeers deal less per figure; cavalry do not', () => {
    const muskets = createUnit('infantry', 1, 3), enemy = createUnit('infantry', 2, 5);
    const placements: Array<[number, number, Unit]> = [[1, 1, muskets], [1, 2, enemy]];
    const dry = attackSquare(field(placements), [{ col: 1, row: 1 }], { col: 1, row: 2 }).attackResult;
    const wet = attackSquare(field(placements, 'rain'), [{ col: 1, row: 1 }], { col: 1, row: 2 }).attackResult;
    expect(dry.damagePoints).toBe(3 * BASE_POWER);
    expect(wet.damagePoints).toBe(3 * (BASE_POWER - RAIN_MUSKET_PENALTY));
    // The defending musketeers' powder is wet too: dry, four figures survive to fire back; wet, all five do.
    expect(dry.returnFire![0]!.healthDamage).toBe(4 * RETURN_FIRE_POWER);
    expect(wet.returnFire![0]!.healthDamage).toBe(5 * (RETURN_FIRE_POWER - RAIN_MUSKET_PENALTY));
    const forecast = forecastAttack(field(placements, 'rain'), [{ col: 1, row: 1 }], { col: 1, row: 2 });
    expect(forecast.pools[0]!.modifiers).toContain(`rain −${RAIN_MUSKET_PENALTY}`);
    expect(forecast.roleNotes.some(note => note.startsWith('Rain'))).toBe(true);

    const riders = createUnit('cavalry', 1, 3);
    const cavalry = (weather?: Weather) => attackSquare(field([[1, 1, riders], [1, 2, enemy]], weather), [{ col: 1, row: 1 }], { col: 1, row: 2 }).attackResult.damagePoints;
    expect(cavalry('rain')).toBe(cavalry());
  });

  test('rain never takes a volley below the minimum damage per figure', () => {
    // Into a farmhouse: 16 − 8 cover − 6 rain would be 2; it stays at the floor, never less.
    const muskets = createUnit('infantry', 1, 3), garrison = createUnit('infantry', 2, 3);
    const wet = attackSquare(field([[1, 1, muskets], [1, 2, garrison]], 'rain', [[1, 2, 'farmhouse']]), [{ col: 1, row: 1 }], { col: 1, row: 2 }).attackResult;
    expect(BASE_POWER - FARMHOUSE_COVER - RAIN_MUSKET_PENALTY).toBeLessThanOrEqual(MIN_POWER);
    expect(wet.damagePoints).toBe(3 * MIN_POWER);
  });

  test('a Stand to volley is weaker in the rain', () => {
    const riders = createUnit('cavalry', 1, 3), guard: Unit = { ...createUnit('infantry', 2, 3), alert: true };
    const volley = (weather?: Weather) => overwatchVolley(moveUnit(field([[2, 0, riders], [2, 2, guard]], weather), riders.id, { col: 2, row: 0 }, { col: 2, row: 1 }))!.attack;
    expect(volley().damagePoints).toBe(3 * OVERWATCH_POWER);
    expect(volley('rain').damagePoints).toBe(3 * (OVERWATCH_POWER - RAIN_MUSKET_PENALTY));
  });
});

describe('weather in battles', () => {
  test('is part of the fingerprint and replays, and only known kinds are accepted', () => {
    const state = field([[1, 0, createUnit('infantry', 1, 2)], [1, 3, createUnit('infantry', 2, 2)]]);
    expect(stateFingerprint({ ...state, weather: 'rain' })).not.toBe(stateFingerprint(state));
    const replay = (weather: unknown) => ({ version: 2, rules: RULES_VERSION, initial: { ...state, weather }, commands: [],
      final: stateFingerprint({ ...state, weather } as GameState) });
    for (const weather of WEATHERS) expect(replayBattle(replay(weather)).at(-1)!.weather).toBe(weather);
    expect(() => replayBattle(replay('snow'))).toThrow();
  });

  test('an online host cannot start a match with weather, not even an empty one', () => {
    const start = createDeploymentState(SCENARIOS[0]!);
    expect(isFairInitialState(start, 0)).toBe(true);
    expect(isFairInitialState({ ...start, weather: 'fog' }, 0)).toBe(false);
    expect(isFairInitialState({ ...start, weather: null }, 0)).toBe(false);
  });
});

describe('weather drawing', () => {
  test('neighbouring drops, banks and tiles get unrelated places, not lanes', () => {
    // The first value for consecutive seeds must spread across the whole range, or rain falls in fixed columns.
    const first = Array.from({ length: 200 }, (_, i) => hash(i, 1));
    expect(Math.min(...first)).toBeLessThan(0.05);
    expect(Math.max(...first)).toBeGreaterThan(0.95);
    const mean = first.reduce((a, b) => a + b, 0) / first.length;
    expect(mean).toBeGreaterThan(0.4); expect(mean).toBeLessThan(0.6);
    // A drop lands somewhere new on each fall.
    const lands = Array.from({ length: 50 }, (_, cycle) => hash(7, 1000 + cycle * 2));
    expect(Math.max(...lands) - Math.min(...lands)).toBeGreaterThan(0.8);
    // Stable: the same inputs always give the same value.
    expect(hash(3, 4)).toBe(hash(3, 4));
  });
});

describe('Horde weather', () => {
  test('the opening battle is clear; later routes draw weather from their own stream, the same for every player', () => {
    const run = startHorde(undefined, { commander: 'drillmaster', seed: 99 });
    expect(createHordeBattle(run).weather).toBeUndefined();
    const seen = new Set<Weather | undefined>();
    let routes = 0;
    for (let wave = 2; wave <= 10; wave++) for (let seed = 1; seed <= 30; seed++) {
      const at = { ...run, seed, wave };
      const plans = chooseHordeRoutes(at, hordeRandom(at, 'routes'));
      expect(chooseHordeRoutes(at, hordeRandom(at, 'routes'))).toEqual(plans);
      for (const plan of plans) {
        seen.add(plan.weather); routes++;
        expect(createHordeBattle({ ...at, plan }).weather).toBe(plan.weather);
      }
    }
    expect([...seen].sort()).toEqual([...WEATHERS, undefined].sort());
    // Weather never shifts the routes' own draws: armies, ground and marches stay as they were.
    const at = { ...run, wave: 4 };
    const strip = (plans: ReturnType<typeof chooseHordeRoutes>) => plans.map(({ weather: _, ...plan }) => plan);
    expect(strip(chooseHordeRoutes(at, () => 0.4, () => 0.2, () => 0.1))).toEqual(strip(chooseHordeRoutes(at, () => 0.4, () => 0.2, () => 0.9)));
    expect(chooseHordeRoutes(at, () => 0.4, () => 0.2, () => WEATHER_CHANCE).every(plan => !plan.weather)).toBe(true);
    expect(routes).toBeGreaterThan(0);
  });

  test('a Horde battle in weather is recorded, saved and replayed with its weather', () => {
    const values = new Map<string, string>();
    const storage = { getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => { values.set(key, value); }, removeItem: (key: string) => { values.delete(key); } };
    const start = startHorde(undefined, { commander: 'drillmaster', seed: 5 });
    const run = { ...start, plan: { ...start.plan!, weather: 'fog' as const } };
    let state = readyDeployment(quickDeployment({ ...createHordeBattle(run), currentPlayer: 2 }));
    state = confirmHandoff(readyDeployment(quickDeployment({ ...state, phase: 'deployment' })));
    expect(state.weather).toBe('fog');
    const recording = new BattleRecording(), after = confirmHandoff(endTurn(state));
    recording.capture(state, endTurn(state)); recording.capture(endTurn(state), after);
    const save: HordeSave = { version: 1, run, stage: 'battle', dailyDay: null, boardRun: false, difficulty: 'recruit', report: [], summary: '',
      battle: { replay: recording.export()!, strongest: null, bestBlue: null } };
    expect(writeHordeSave(false, save, storage)).toBe(true);
    const frames = replayBattle(loadHordeSave(false, storage)!.battle!.replay);
    expect(frames.every(frame => frame.weather === 'fog')).toBe(true);
    expect(stateFingerprint(frames.at(-1)!)).toBe(stateFingerprint(after));
  });

  test('saves keep a route\'s weather and reject unknown kinds', () => {
    const values = new Map<string, string>();
    const storage = { getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => { values.set(key, value); }, removeItem: (key: string) => { values.delete(key); } };
    const run = startHorde(undefined, { commander: 'guard', seed: 12345 });
    const save = (weather: unknown): HordeSave => ({ version: 1, run: { ...run, plan: { ...run.plan!, weather } as HordeSave['run']['plan'] },
      stage: 'battle', dailyDay: null, boardRun: false, difficulty: 'recruit', report: [], summary: '' });
    expect(writeHordeSave(false, save('mud'), storage)).toBe(true);
    expect(loadHordeSave(false, storage)!.run.plan!.weather).toBe('mud');
    writeHordeSave(false, save('snow'), storage);
    expect(loadHordeSave(false, storage)).toBeNull();
  });
});
