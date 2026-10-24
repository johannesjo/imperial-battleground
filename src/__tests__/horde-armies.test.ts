import { describe, expect, test } from 'bun:test';
import { chooseHordeRoute, chooseHordeRoutes, completeHordeWave, createHordeBattle, dailySeed, dugInTerrain, HORDE_ARMIES, hordeRandom, hordeSpoils, startHorde, type HordeArmyId, type HordePlan, type HordeRun } from '../horde';
import { placeDeployment } from '../deployment';
import { confirmHandoff, endTurn, ordersPerTurn } from '../actions';
import { BattleRecording, replayBattle } from '../commands';
import { CANISTER_POWER, DEFAULT_AP, OPENING_BARRAGE_ORDERS, OPENING_TURNS, type GameState } from '../types';
import type { TerrainMap } from '../terrain';

const OPEN: TerrainMap = Array.from({ length: 4 }, () => ['plain', 'plain', 'plain'] as const);
const battle = (army: HordeArmyId, run: HordeRun = startHorde(), terrain = OPEN) => createHordeBattle(chooseHordeRoute(run, { army, terrain }));
const victory = (state: GameState): GameState => ({ ...state, phase: 'game-over', winner: 1 });

describe('enemy army archetypes', () => {
  test('every army has a short one-line description for phone route cards', () => {
    for (const army of Object.values(HORDE_ARMIES)) {
      expect(army.description.length).toBeLessThanOrEqual(48);
      expect(army.description).not.toContain('\n');
      expect(army.title.length).toBeLessThanOrEqual(16);
    }
  });

  test('every army fields at least two regiments that aren\'t guns in its smallest waves', () => {
    // An army left with only guns has lost: one fallen musketeer regiment must not end a three-regiment battle.
    for (const army of Object.values(HORDE_ARMIES)) expect(army.pattern.slice(0, 3).filter(type => type !== 'artillery').length).toBeGreaterThanOrEqual(2);
  });

  test('the Siege Train is gun-heavy once it grows and its guns fire canister, without giving blue canister', () => {
    const state = battle('siege', { ...startHorde(), wave: 3 });
    const types = state.p2Reserve.map(unit => unit.type);
    expect(types.filter(type => type === 'artillery').length).toBeGreaterThan(types.length / 2);
    expect(state.canister).toEqual([2]);
    expect(battle('line').canister).toBeUndefined();
    expect(HORDE_ARMIES.siege.description).toContain(`${CANISTER_POWER}`);
  });

  test('the Raiding Party is mostly cavalry with extra orders on red\'s opening turns only', () => {
    const state = battle('raiders');
    const types = state.p2Reserve.map(unit => unit.type);
    expect(types.filter(type => type === 'cavalry').length).toBeGreaterThan(types.length / 2);
    expect(state.openingOrders).toEqual({ 2: OPENING_BARRAGE_ORDERS });
    expect(state.actionPoints).toBe(DEFAULT_AP);
    expect(ordersPerTurn(state, 2, 1)).toBe(DEFAULT_AP + OPENING_BARRAGE_ORDERS);
    expect(ordersPerTurn(state, 2, OPENING_TURNS)).toBe(DEFAULT_AP + OPENING_BARRAGE_ORDERS);
    expect(ordersPerTurn(state, 2, OPENING_TURNS + 1)).toBe(DEFAULT_AP);
  });

  test('a raiding party led by the Hammer keeps one opening edge, so its replay still verifies', () => {
    const run = { ...startHorde(undefined, { commander: 'drillmaster', seed: 1 }), wave: 5, marshals: ['hammer', 'anvil'] as const };
    const state = battle('raiders', run);
    expect(state.openingOrders).toEqual({ 2: OPENING_BARRAGE_ORDERS });
    for (const army of ['raiders', 'siege', 'woods'] as const) {
      const start = { ...battle(army, run), phase: 'playing' as const, currentPlayer: 1 as const };
      const recording = new BattleRecording();
      const handoff = endTurn(start);
      recording.capture(start, handoff);
      const red = confirmHandoff(handoff);
      recording.capture(handoff, red);
      expect(() => replayBattle(JSON.parse(JSON.stringify(recording.export())))).not.toThrow();
    }
  });

  test('the Siege Train card art reads as guns, unlike the Gun Line', () => {
    expect(HORDE_ARMIES.siege.pattern.slice(0, 3)).not.toEqual(HORDE_ARMIES.battery.pattern.slice(0, 3));
  });

  test('the Woods Screen fights from woods across its home row', () => {
    const state = battle('woods');
    expect(state.grid[3]!.map(square => square.terrain)).toEqual(['woods', 'woods', 'woods']);
    expect(state.grid.slice(0, 3).flat().every(square => square.terrain === 'plain')).toBe(true);
    for (let i = 0; i < 20; i++) {
      const routes = chooseHordeRoutes({ ...startHorde(), wave: 4 }, hordeRandom({ seed: i, wave: 4 }, 'routes'));
      for (const plan of routes) if (plan.army === 'woods') expect(plan.terrain[3]).toEqual(['woods', 'woods', 'woods']);
    }
    expect(dugInTerrain(OPEN)[0]).toEqual(['plain', 'plain', 'plain']);
  });

  test('each new army brings its own spoils', () => {
    const run = startHorde();
    const spoils = (army: HordeArmyId) => hordeSpoils(run, { army, terrain: OPEN });
    expect(spoils('siege')).toContain('+1 captured field gun');
    expect(spoils('raiders')).toContain('+1 captured cavalry regiment');
    expect(spoils('woods')).toContain('+2 XP per deployed survivor');
    const plan: HordePlan = { army: 'raiders', terrain: OPEN }, chosen = chooseHordeRoute(run, plan);
    const next = completeHordeWave(chosen, victory(placeDeployment(createHordeBattle(chosen), chosen.army[0]!.id, { col: 1, row: 0 })));
    expect(next.army.slice(chosen.army.length).map(unit => unit.type)).toEqual(['infantry', 'cavalry']);
  });

  test('daily routes stay seeded: the same day offers the same battles, and every army can appear', () => {
    const seed = dailySeed('2026-10-10');
    const routes = (wave: number) => chooseHordeRoutes({ ...startHorde(undefined, { commander: 'gunner', seed }), wave }, hordeRandom({ seed, wave }, 'routes'));
    for (let wave = 1; wave <= 10; wave++) expect(routes(wave)).toEqual(routes(wave));
    const seen = new Set<HordeArmyId>();
    for (let day = 1; day <= 60; day++) {
      const s = dailySeed(`2026-11-${day}`);
      for (const plan of chooseHordeRoutes({ ...startHorde(), seed: s, wave: 2 }, hordeRandom({ seed: s, wave: 2 }, 'routes'))) seen.add(plan.army);
    }
    expect([...seen].sort() as string[]).toEqual(Object.keys(HORDE_ARMIES).sort());
  });
});
