import { afterEach, describe, expect, test } from 'bun:test';
import { attackSquare, checkWinCondition, confirmHandoff, deployUnit, endTurn, moveUnit, previewAttack } from '../actions';
import { computerStep } from '../ai';
import { createBattleState, createInitialState, createUnit } from '../game-state';
import { canDeploy, getValidMoves } from '../rules';
import { BASE_POWER, MAX_POWER, SCENARIOS } from '../types';
import type { GameState, GridRow, Unit } from '../types';

function battlefield(placements: Array<[number, number, Unit]>): GameState {
  const state = { ...createInitialState(), phase: 'playing' as const };
  return { ...state, grid: state.grid.map((row, r) => row.map((sq, c) => ({ ...sq,
    units: placements.filter(([col, rr]) => col === c && rr === r).map(([, , unit]) => unit),
  })) as unknown as GridRow) };
}
const random = Math.random;
afterEach(() => { Math.random = random; });

describe('battle objectives and activations', () => {
  test('a breakthrough wins with enemy troops and reserves still alive', () => {
    const cavalry = createUnit('cavalry', 1, 2);
    let state = battlefield([[1, 2, cavalry], [0, 0, createUnit('artillery', 2, 2)]]);
    state = { ...state, actionPoints: 0, p2Reserve: [createUnit('infantry', 2, 3)] };
    const moved = moveUnit(state, cavalry.id, { col: 1, row: 2 }, { col: 1, row: 3 });
    expect(checkWinCondition(moved)).toBe(1);
    expect(moved.actionPoints).toBe(0);
  });
  test('flag capture works for player two', () => {
    expect(checkWinCondition(battlefield([[1, 0, createUnit('infantry', 2, 2)], [0, 2, createUnit('infantry', 1, 2)]]))).toBe(2);
  });
  test('deployment rejects hostile squares and exhausts reinforcements', () => {
    const cavalry = createUnit('cavalry', 1, 3);
    const state = { ...battlefield([[0, 0, createUnit('infantry', 2, 2)]]), p1Reserve: [cavalry] };
    expect(canDeploy(state, 1, { col: 0, row: 0 })).toBe(false);
    expect(deployUnit(state, cavalry.id, { col: 0, row: 0 })).toBe(state);
    const deployed = deployUnit(state, cavalry.id, { col: 2, row: 0 });
    expect(deployed.grid[0]![2]!.units[0]!.hasAttacked).toBe(true);
    expect(moveUnit(deployed, cavalry.id, { col: 2, row: 0 }, { col: 2, row: 1 })).toBe(deployed);
  });
  test('engaged troops can withdraw but cannot slide along the enemy line', () => {
    const unit = createUnit('infantry', 1, 3);
    const state = battlefield([[0, 1, unit], [0, 2, createUnit('infantry', 2, 3)], [1, 2, createUnit('infantry', 2, 3)]]);
    const moves = getValidMoves(state, unit, { col: 0, row: 1 });
    expect(moves).toContainEqual({ col: 0, row: 0 });
    expect(moves).not.toContainEqual({ col: 1, row: 1 });
  });
  test('cavalry cannot bypass a screen in the middle of a two-square move', () => {
    const cavalry = createUnit('cavalry', 1, 3);
    const state = battlefield([[0, 0, cavalry], [1, 1, createUnit('infantry', 2, 3)]]);
    const moves = getValidMoves(state, cavalry, { col: 0, row: 0 });
    expect(moves).toContainEqual({ col: 0, row: 1 });
    expect(moves).not.toContainEqual({ col: 0, row: 2 });
    expect(moves).not.toContainEqual({ col: 2, row: 0 });
  });
  test('invalid movement cannot teleport or move an enemy', () => {
    const unit = createUnit('infantry', 1, 2);
    const state = battlefield([[0, 0, unit]]);
    expect(moveUnit(state, unit.id, { col: 0, row: 0 }, { col: 2, row: 3 })).toBe(state);
    const enemyTurn = { ...state, currentPlayer: 2 as const };
    expect(moveUnit(enemyTurn, unit.id, { col: 0, row: 0 }, { col: 0, row: 1 })).toBe(enemyTurn);
  });
});

describe('predictable assault resolution', () => {
  test('screened artillery does not penalize the defending formation', () => {
    const state = battlefield([[0, 1, createUnit('infantry', 1, 3)], [0, 2, createUnit('infantry', 2, 3)], [0, 2, createUnit('artillery', 2, 3)]]);
    const plan = previewAttack(state, [{ col: 0, row: 1 }], { col: 0, row: 2 });
    expect(plan.power).toBe(BASE_POWER);
    expect(attackSquare(state, [{ col: 0, row: 1 }], { col: 0, row: 2 }).attackResult.damagePoints).toBe(48);
  });
  test('exposed artillery takes increased damage, but invalid attacks do nothing', () => {
    const state = battlefield([[0, 1, createUnit('infantry', 1, 3)], [0, 2, createUnit('artillery', 2, 3)]]);
    expect(attackSquare(state, [{ col: 0, row: 1 }], { col: 0, row: 2 }).attackResult.damagePoints).toBe(60);
    expect(attackSquare(state, [], { col: 0, row: 2 }).state).toBe(state);
  });
  test('duplicate source squares cannot multiply shots or damage', () => {
    const state = battlefield([[0, 1, createUnit('infantry', 1, 2)], [0, 2, createUnit('infantry', 2, 5)]]);
    const result = attackSquare(state, [{ col: 0, row: 1 }, { col: 0, row: 1 }], { col: 0, row: 2 });
    expect(result.attackResult.totalShots).toBe(2);
    expect(result.attackResult.damagePoints).toBe(32);
  });
  test('forecast uses distinct artillery ranges and excludes unreachable units', () => {
    const state = battlefield([[0, 0, createUnit('artillery', 1, 2)], [0, 1, createUnit('artillery', 1, 2)], [2, 0, createUnit('infantry', 1, 3)], [0, 2, createUnit('infantry', 2, 5)]]);
    const plan = previewAttack(state, [{ col: 0, row: 0 }, { col: 0, row: 1 }, { col: 2, row: 0 }], { col: 0, row: 2 });
    expect(plan.totalShots).toBe(4);
    expect(plan.damage).toBeCloseTo(1.6);
    expect(plan.damagePoints).toBe(64);
    expect(plan.power).toBeLessThanOrEqual(MAX_POWER);
  });
  test('a surviving regiment falls back after losing two strength', () => {
    const defender = createUnit('infantry', 2, 3);
    const state = battlefield([[0, 1, createUnit('infantry', 1, 5)], [0, 2, defender]]);
    const result = attackSquare(state, [{ col: 0, row: 1 }], { col: 0, row: 2 });
    expect(result.state.grid[2]![0]!.units).toHaveLength(0);
    expect(result.state.grid[3]![0]!.units[0]!.level).toBe(1);
    expect(result.attackResult.retreats).toEqual([{ col: 0, row: 3 }]);
  });
  test('a cornered regiment loses one more figure instead of overlapping another army', () => {
    const state = battlefield([[0, 1, createUnit('infantry', 1, 5)], [0, 2, createUnit('infantry', 2, 4)], [0, 3, createUnit('infantry', 1, 3)]]);
    const result = attackSquare(state, [{ col: 0, row: 1 }], { col: 0, row: 2 });
    expect(result.state.grid[2]![0]!.units[0]).toMatchObject({ level: 1, wounds: 0, shaken: true });
    expect(result.state.grid[3]![0]!.units).toHaveLength(1);
    expect(result.attackResult.retreats).toHaveLength(0);
    expect(result.attackResult.cornered).toHaveLength(1);
  });
});

describe('formations and solo opponent', () => {
  test('all scenarios start with legal mirrored formations and their complete armies', () => {
    for (const scenario of SCENARIOS) {
      const state = createBattleState(scenario);
      expect(checkWinCondition(state)).toBeNull();
      for (const player of [1, 2]) {
        const field = state.grid.flat().flatMap(sq => sq.units).filter(u => u.owner === player);
        const reserve = player === 1 ? state.p1Reserve : state.p2Reserve;
        expect(field.length).toBeGreaterThan(0);
        expect(field.length + reserve.length).toBe(scenario.army.length);
      }
      for (const sq of state.grid.flat()) expect(sq.units.length).toBeLessThanOrEqual(3);
    }
  });
  test('computer captures an exposed flag', () => {
    const state = battlefield([[1, 2, createUnit('cavalry', 1, 2)], [0, 0, createUnit('artillery', 2, 2)]]);
    const result = computerStep(state);
    expect(result).not.toBeNull();
    expect(checkWinCondition(result!.state)).toBe(1);
  });
  test('computer moves guns into a firing column even after attack orders are spent', () => {
    for (const player of [1, 2] as const) for (const actionPoints of [0, 2]) {
      const gun = createUnit('artillery', player, 3), enemy = createUnit('infantry', player === 1 ? 2 : 1, 3);
      const home = player === 1 ? 0 : 3, opposite = 3 - home;
      const state = { ...battlefield([[1, home, gun], [2, opposite, enemy]]), currentPlayer: player, actionPoints };
      const step = computerStep(state)!;
      expect(step).not.toBeNull();
      expect(step.state.grid[home]![2]!.units.some(u => u.id === gun.id)).toBe(true);
      expect(step.state.grid[home]![2]!.units[0]!.hasMoved).toBe(true);
      expect(step.state.actionPoints).toBe(actionPoints);
      expect(step.attackResult).toBeUndefined();
    }
  });
  test('guns leave an empty hill column and approach a target two columns away', () => {
    const gun = createUnit('artillery', 1, 3);
    const state = battlefield([[2, 0, gun], [0, 3, createUnit('infantry', 2, 3)]]);
    const hillState = { ...state, grid: state.grid.map((row, r) => row.map((sq, c) => ({ ...sq, terrain: r === 0 && c === 2 ? 'hill' as const : sq.terrain })) as unknown as GridRow) };
    const first = computerStep(hillState)!;
    expect(first.state.grid[0]![1]!.units[0]!.id).toBe(gun.id);
    const nextTurn = confirmHandoff(endTurn(confirmHandoff(endTurn(first.state))));
    expect(computerStep(nextTurn)!.state.grid[0]![0]!.units[0]!.id).toBe(gun.id);
  });
  test('guns fire at an available target instead of repositioning needlessly', () => {
    const state = battlefield([[0, 0, createUnit('artillery', 1, 3)], [0, 3, createUnit('infantry', 2, 3)]]);
    expect(computerStep(state)!.attackResult).toBeDefined();
    expect(computerStep({ ...state, actionPoints: 0 })).toBeNull();
  });
  test('Veteran screens threatened guns while Recruit uses simpler forward movement', () => {
    const gun = { ...createUnit('artillery', 1, 3), hasAttacked: true };
    const infantry = createUnit('infantry', 1, 3);
    const state = battlefield([[0, 0, gun], [1, 1, infantry], [0, 2, createUnit('cavalry', 2, 3)], [2, 3, createUnit('infantry', 2, 2)]]);
    const veteran = computerStep(state, 'veteran')!, recruit = computerStep(state, 'recruit')!;
    expect(veteran.state.grid[1]![0]!.units.some(u => u.id === infantry.id)).toBe(true);
    expect(recruit.state.grid[2]![1]!.units.some(u => u.id === infantry.id)).toBe(true);
    expect(computerStep(state, 'veteran')).toEqual(veteran);
    expect(computerStep(state, 'recruit')).toEqual(recruit);
    expect(veteran.state.actionPoints).toBe(recruit.state.actionPoints);
    expect(veteran.state.grid[0]![0]!.units[0]!.level).toBe(gun.level);
  });
  test.each([...SCENARIOS])('computer completes $name without RNG, illegal stacks or mixed ownership', (scenario) => {
    Math.random = () => { throw Error('Unexpected RNG'); };
    let state = createBattleState(scenario);
    for (let turn = 0; turn < 24 && !checkWinCondition(state); turn++) {
      let actions = 0;
      while (actions < 40 && !checkWinCondition(state)) {
        const step = computerStep(state);
        if (!step) break;
        expect(step.state).not.toBe(state);
        expect(computerStep(state)).toEqual(step);
        state = step.state;
        for (const square of state.grid.flat()) {
          expect(square.units.length).toBeLessThanOrEqual(3);
          expect(new Set(square.units.map(u => u.owner)).size).toBeLessThanOrEqual(1);
        }
        expect(state.actionPoints).toBeGreaterThanOrEqual(0);
        actions++;
      }
      expect(actions).toBeLessThan(40);
      if (!checkWinCondition(state)) state = confirmHandoff(endTurn(state));
    }
    expect(checkWinCondition(state)).not.toBeNull();
  });
});
