import { describe, expect, test } from 'bun:test';
import { attackSquare, checkWinCondition, confirmHandoff, endTurn, moveUnit, moveUnits, previewAttack } from '../actions';
import { computerStep } from '../ai';
import { BRAVE_ID_PREFIX, defenceOrder, isBrave } from '../combat';
import { assaultFeedback, unitName } from '../feedback';
import { candidatesFor, planAssault } from '../assault-plan';
import { volleyTime } from '../art';
import { isFairInitialState } from '../online-core';
import { BattleRecording, replayBattle } from '../commands';
import { createDeploymentState, placeDeployment, quickDeployment } from '../deployment';
import { createInitialState, createUnit, getSquare } from '../game-state';
import { chooseHordeRoute, chooseHordeRoutes, dailySeed, hordeRandom, completeHordeWave, createHordeBattle, HORDE_ARMIES, hordeSpoils, startHorde } from '../horde';
import { getValidAttacks, getValidGroupMoves, getValidMoves } from '../rules';
import { CLASSIC_TERRAIN, frontierTerrain, randomTerrain } from '../terrain';
import { AMBUSH_POWER, BASE_POWER, OPEN_GROUND_PENALTY, SCENARIOS, assaultVerb } from '../types';
import type { GameState, GridRow, Square, Unit } from '../types';

function field(placements: Array<[number, number, Unit]>, terrain: Array<[number, number, Square['terrain']]> = []): GameState {
  const state = createInitialState();
  return { ...state, phase: 'playing', grid: state.grid.map((row, r) => row.map((sq, c) => ({ ...sq,
    units: placements.filter(([col, rr]) => col === c && rr === r).map(([, , u]) => u),
    terrain: terrain.find(([col, rr]) => col === c && rr === r)?.[2],
  })) as unknown as GridRow) };
}
const has = (list: Array<{ col: number; row: number }>, col: number, row: number) => list.some(p => p.col === col && p.row === row);

describe('Native warriors', () => {
  test('move up to two tiles and can still strike after moving one, but not two', () => {
    const warriors = createUnit('warriors', 1, 3);
    const state = field([[0, 0, warriors], [0, 2, createUnit('infantry', 2, 2)], [1, 2, createUnit('infantry', 2, 2)]]);
    const moves = getValidMoves(state, warriors, { col: 0, row: 0 });
    expect(has(moves, 1, 1)).toBe(true);
    expect(has(moves, 2, 0)).toBe(true);
    const one = moveUnit(state, warriors.id, { col: 0, row: 0 }, { col: 0, row: 1 });
    expect(getValidAttacks(one, { col: 0, row: 1 }, warriors.id)).toEqual([{ col: 0, row: 2 }]);
    const two = moveUnit(state, warriors.id, { col: 0, row: 0 }, { col: 1, row: 1 });
    expect(getSquare(two, { col: 1, row: 1 })!.units).toHaveLength(1);
    expect(getValidAttacks(two, { col: 1, row: 1 }, warriors.id)).toEqual([]);
  });

  test('are never pinned by an enemy line, unlike musketeers', () => {
    const warriors = createUnit('warriors', 1, 2), musketeers = createUnit('infantry', 1, 2);
    const state = field([[1, 1, warriors], [1, 1, musketeers], [0, 2, createUnit('infantry', 2, 2)], [1, 2, createUnit('infantry', 2, 2)]]);
    // Sliding along the enemy line stays next to it: only warriors may do that.
    expect(has(getValidMoves(state, warriors, { col: 1, row: 1 }), 0, 1)).toBe(true);
    expect(has(getValidMoves(state, musketeers, { col: 1, row: 1 }), 0, 1)).toBe(false);
    // A formation moves only where every regiment may go.
    expect(has(getValidGroupMoves(state, [warriors, musketeers], { col: 1, row: 1 }), 0, 1)).toBe(false);
  });

  test('mounted braves are cavalry that are never pinned', () => {
    const brave = { ...createUnit('cavalry', 1, 2), id: `${BRAVE_ID_PREFIX}x` }, cavalry = createUnit('cavalry', 1, 2);
    const state = field([[1, 1, brave], [1, 1, cavalry], [0, 2, createUnit('infantry', 2, 2)], [1, 2, createUnit('infantry', 2, 2)]]);
    expect(has(getValidMoves(state, brave, { col: 1, row: 1 }), 0, 1)).toBe(true);
    expect(has(getValidMoves(state, cavalry, { col: 1, row: 1 }), 0, 1)).toBe(false);
    expect(unitName(brave)).toBe('Mounted braves');
    expect(unitName(cavalry)).toBe('Cavalry');
    // An infantry regiment with the prefix is not a brave.
    expect(isBrave({ ...createUnit('infantry', 1, 2), id: `${BRAVE_ID_PREFIX}y` })).toBe(false);
  });

  test('assaults and forecasts name native troops correctly', () => {
    expect(assaultVerb(['warriors'])).toBe('ATTACK');
    expect(assaultVerb(['infantry', 'artillery'])).toBe('FIRE');
    expect(volleyTime(0, 0, 'warriors')).toBe(volleyTime(0, 0, 'infantry'));
    const brave = { ...createUnit('cavalry', 1, 2), id: `${BRAVE_ID_PREFIX}z` };
    const state = field([[1, 1, brave], [1, 2, createUnit('warriors', 2, 2)]]);
    const forecast = assaultFeedback(state, [{ col: 1, row: 1 }], { col: 1, row: 2 }, [brave.id]);
    expect(forecast.reasons.some(r => r.startsWith('Mounted braves:'))).toBe(true);
    expect(forecast.reasons.some(r => r.startsWith('Defence order: musketeers → warriors → cavalry'))).toBe(true);
  });

  test('warriors two tiles away are planned to move one and strike in the same order', () => {
    const warriors = createUnit('warriors', 1, 3);
    const state = { ...field([[0, 0, warriors], [0, 2, createUnit('infantry', 2, 2)]], [[0, 1, 'woods']]), actionPoints: 2 };
    const plan = planAssault(state, [warriors.id], [{ col: 0, row: 0 }], { col: 0, row: 2 });
    expect(plan?.rides).toHaveLength(1);
    expect(plan!.ids).toEqual([warriors.id]);
    // From the wooded approach the strike is an ambush.
    expect(plan!.rides[0]!.via).toEqual({ col: 0, row: 1 });
    expect(previewAttack(plan!.state, plan!.squares, { col: 0, row: 2 }, plan!.ids).pools[0]!.modifiers).toContain(`ambush +${AMBUSH_POWER}`);
    expect(candidatesFor(state, { col: 0, row: 2 })).toContain(warriors.id);
  });

  test('online guests reject a starting state that smuggles in mounted braves', () => {
    const initial = createDeploymentState(SCENARIOS[1]!);
    expect(isFairInitialState(initial, 1)).toBe(true);
    const cavalry = initial.p1Reserve.find(u => u.type === 'cavalry')!;
    const smuggled = { ...initial, p1Reserve: initial.p1Reserve.map(u => u === cavalry ? { ...u, id: `${BRAVE_ID_PREFIX}${u.id}` } : u) };
    expect(isFairInitialState(smuggled, 1)).toBe(false);
  });

  test('warband formations take their full two-tile routes together', () => {
    const a = createUnit('warriors', 1, 2), b = createUnit('warriors', 1, 2);
    const state = field([[1, 0, a], [1, 0, b]]);
    expect(has(getValidGroupMoves(state, [a, b], { col: 1, row: 0 }), 1, 2)).toBe(true);
    const moved = moveUnits(state, [a.id, b.id], { col: 1, row: 0 }, { col: 1, row: 2 });
    expect(getSquare(moved, { col: 1, row: 2 })!.units).toHaveLength(2);
  });

  test('ambush from woods and suffer in the open, in forecast and resolution alike', () => {
    const units = (): Array<[number, number, Unit]> => [[1, 1, createUnit('warriors', 1, 3)], [1, 2, createUnit('infantry', 2, 5)]];
    const woods = field(units(), [[1, 1, 'woods']]);
    const open = field(units());
    const from = [{ col: 1, row: 1 }], target = { col: 1, row: 2 };
    expect(previewAttack(woods, from, target).pools[0]!.power).toBe(BASE_POWER + AMBUSH_POWER);
    expect(previewAttack(open, from, target).pools[0]!.power).toBe(BASE_POWER - OPEN_GROUND_PENALTY);
    expect(attackSquare(woods, from, target).attackResult.damagePoints).toBe(3 * (BASE_POWER + AMBUSH_POWER));
    expect(attackSquare(open, from, target).attackResult.damagePoints).toBe(3 * (BASE_POWER - OPEN_GROUND_PENALTY));
    expect(previewAttack(woods, from, target).roleNotes.some(note => note.startsWith('Ambush'))).toBe(true);
  });

  test('cannot form square or enter a farmhouse, and stand behind musketeers', () => {
    const warriors = createUnit('warriors', 1, 2), musketeers = createUnit('infantry', 1, 2), cavalry = createUnit('cavalry', 1, 2);
    const state = field([[1, 0, warriors]], [[1, 1, 'farmhouse']]);
    expect(has(getValidMoves(state, warriors, { col: 1, row: 0 }), 1, 1)).toBe(false);
    expect(defenceOrder([cavalry, warriors, musketeers]).map(u => u.type)).toEqual(['infantry', 'warriors', 'cavalry']);
  });

  test('quick formation puts warriors in home-row woods first', () => {
    const run = chooseHordeRoute(startHorde(), { army: 'natives', terrain: [
      ['plain', 'plain', 'plain'], ['plain', 'woods', 'plain'], ['plain', 'woods', 'plain'], ['woods', 'plain', 'plain']] });
    const battle = createHordeBattle(run);
    const red = quickDeployment({ ...battle, currentPlayer: 2 });
    expect(getSquare(red, { col: 0, row: 3 })!.units.some(u => u.type === 'warriors')).toBe(true);
  });
});

describe('Native War Party in Horde', () => {
  test('is warriors and mounted braves, no guns, fought on wooded ground without farmhouses', () => {
    expect(new Set(HORDE_ARMIES.natives.pattern)).toEqual(new Set(['warriors', 'cavalry'] as const));
    for (let seed = 0; seed < 50; seed++) {
      let x = seed + 1;
      const random = () => (x = (x * 16807) % 2147483647) / 2147483647;
      const map = frontierTerrain(randomTerrain({ symmetric: false }, random));
      expect(map.flat()).not.toContain('farmhouse');
      expect(map.slice(1, 3).flat().filter(t => t === 'woods').length).toBeGreaterThanOrEqual(2);
    }
    const run = chooseHordeRoute({ ...startHorde(), wave: 3 }, { army: 'natives', terrain: frontierTerrain(CLASSIC_TERRAIN) });
    const enemy = createHordeBattle(run).p2Reserve;
    expect(enemy.every(u => u.type === 'warriors' || isBrave(u))).toBe(true);
    expect(enemy.some(isBrave)).toBe(true);
    // Other armies' cavalry stay ordinary cavalry.
    expect(createHordeBattle(chooseHordeRoute(run, { army: 'cavalry', terrain: CLASSIC_TERRAIN })).p2Reserve.some(isBrave)).toBe(false);
  });

  test('frontier ground is a fixed transform of the drawn ground, so seeded runs draw as before', () => {
    expect(frontierTerrain([['plain', 'plain', 'hill'], ['plain', 'farmhouse', 'plain'], ['plain', 'plain', 'plain'], ['hill', 'plain', 'plain']]))
      .toEqual([['plain', 'plain', 'hill'], ['woods', 'woods', 'plain'], ['plain', 'plain', 'woods'], ['hill', 'plain', 'plain']]);
    // Already wooded flanks are kept, and the next free flanks are wooded instead.
    expect(frontierTerrain(CLASSIC_TERRAIN).slice(1, 3)).toEqual([['woods', 'plain', 'woods'], ['woods', 'plain', 'woods']]);
  });

  test('a daily seed offers exactly these routes (update deliberately: players on one day must share them)', () => {
    // Recorded when the War Party joined the Horde armies. Any new army, or a change to how routes or
    // their ground are drawn, changes this; ship it as a deliberate change to Daily March offers.
    const run = startHorde(undefined, { commander: 'drillmaster', seed: dailySeed('2026-10-10') });
    const offers = Array.from({ length: 9 }, (_, i) => chooseHordeRoutes({ ...run, wave: i + 2 }, hordeRandom({ ...run, wave: i + 2 }, 'routes'))
      .map(plan => plan.army + (plan.forced ? '!' : '')));
    expect(offers).toEqual([['columns', 'woods'], ['siege', 'columns'], ['woods', 'battery!'], ['battery', 'woods!'], ['woods', 'battery'],
      ['woods', 'natives'], ['columns', 'cavalry!'], ['woods', 'columns'], ['cavalry!', 'battery!']]);
  });

  test('routes to the war party are drawn on frontier ground', () => {
    // The first draw picks the army: natives is the last.
    const routes = chooseHordeRoutes({ ...startHorde(), wave: 2 }, () => 0.99);
    const natives = routes.find(plan => plan.army === 'natives')!;
    expect(natives.terrain.flat()).not.toContain('farmhouse');
    expect(natives.terrain.slice(1, 3).flat().filter(t => t === 'woods').length).toBeGreaterThanOrEqual(2);
  });

  test('victory brings an allied warband, and the spoils say so', () => {
    const start = startHorde();
    const run = chooseHordeRoute(start, { army: 'natives', terrain: start.plan!.terrain });
    expect(hordeSpoils(run, run.plan!)).toContain('+1 allied native warband');
    const deployedId = run.army[0]!.id;
    const won = completeHordeWave(run, { ...placeDeployment(createHordeBattle(run), deployedId, { col: 1, row: 0 }), phase: 'game-over', winner: 1 });
    expect(won.army.slice(run.army.length).map(u => u.type)).toEqual(['infantry', 'warriors']);
    expect(won.army.at(-1)).toMatchObject({ owner: 1, experience: 0, powerBonus: 0 });
  });

  test('the computer plays the war party and its battles replay and verify', () => {
    const start = startHorde();
    const run = chooseHordeRoute({ ...start, wave: 4 }, { army: 'natives', terrain: frontierTerrain(randomTerrain({ symmetric: false }, () => 0.42)) });
    let state = createHordeBattle(run);
    state = quickDeployment(state);
    state = { ...quickDeployment({ ...state, currentPlayer: 2 }), currentPlayer: 1, phase: 'playing', deploymentReady: undefined };
    const recording = new BattleRecording();
    for (let step = 0; step < 60 && state.phase !== 'game-over'; step++) {
      const before = state;
      const next = computerStep(state, 'recruit');
      if (next) {
        const winner = checkWinCondition(next.state);
        state = winner ? { ...next.state, phase: 'game-over', winner } : next.state;
        recording.capture(before, state, next.attackResult); continue;
      }
      const handoff = endTurn(state); recording.capture(state, handoff);
      state = confirmHandoff(handoff); recording.capture(handoff, state);
    }
    expect(state.turnNumber).toBeGreaterThan(1);
    expect(() => replayBattle(JSON.parse(JSON.stringify(recording.export())))).not.toThrow();
  });
});
