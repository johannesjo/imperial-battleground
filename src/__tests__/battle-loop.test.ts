import { afterEach, describe, expect, test } from 'bun:test';
import { attackSquare, checkWinCondition, confirmHandoff, deployUnit, endTurn, moveUnit, previewAttack } from '../actions';
import { computerStep } from '../ai';
import { createBattleState, createInitialState, createUnit } from '../game-state';
import { canDeploy, getValidMoves } from '../rules';
import { BASE_THRESHOLD, MAX_THRESHOLD, SCENARIOS } from '../types';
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
    expect(plan.threshold).toBe(BASE_THRESHOLD);
    Math.random = () => 0.99;
    expect(attackSquare(state, [{ col: 0, row: 1 }], { col: 0, row: 2 }).attackResult.hits).toBe(0);
  });
  test('even exposed artillery takes no automatic damage from misses or invalid attacks', () => {
    const state = battlefield([[0, 1, createUnit('infantry', 1, 3)], [0, 2, createUnit('artillery', 2, 3)]]);
    Math.random = () => 0.99;
    expect(attackSquare(state, [{ col: 0, row: 1 }], { col: 0, row: 2 }).attackResult.hits).toBe(0);
    expect(attackSquare(state, [], { col: 0, row: 2 }).state).toBe(state);
  });
  test('duplicate source squares cannot multiply dice or damage', () => {
    const state = battlefield([[0, 1, createUnit('infantry', 1, 2)], [0, 2, createUnit('infantry', 2, 5)]]);
    Math.random = () => 0;
    const result = attackSquare(state, [{ col: 0, row: 1 }, { col: 0, row: 1 }], { col: 0, row: 2 });
    expect(result.attackResult.totalDice).toBe(2);
    expect(result.attackResult.hits).toBe(2);
  });
  test('forecast uses distinct artillery ranges and excludes unreachable units', () => {
    const state = battlefield([[0, 0, createUnit('artillery', 1, 2)], [0, 1, createUnit('artillery', 1, 2)], [2, 0, createUnit('infantry', 1, 3)], [0, 2, createUnit('infantry', 2, 5)]]);
    const plan = previewAttack(state, [{ col: 0, row: 0 }, { col: 0, row: 1 }, { col: 2, row: 0 }], { col: 0, row: 2 });
    expect(plan.totalDice).toBe(4);
    expect(plan.expectedDamage).toBeCloseTo(1.3);
    expect(plan.missChancePct).toBeCloseTo(100 * 0.5 ** 2 * 0.85 ** 2);
    expect(plan.threshold).toBeLessThanOrEqual(MAX_THRESHOLD);
  });
  test('a surviving regiment falls back after losing two strength', () => {
    const defender = createUnit('infantry', 2, 3);
    const state = battlefield([[0, 1, createUnit('infantry', 1, 2)], [0, 2, defender]]);
    Math.random = () => 0;
    const result = attackSquare(state, [{ col: 0, row: 1 }], { col: 0, row: 2 });
    expect(result.state.grid[2]![0]!.units).toHaveLength(0);
    expect(result.state.grid[3]![0]!.units[0]!.level).toBe(1);
    expect(result.attackResult.retreats).toEqual([{ col: 0, row: 3 }]);
  });
  test('blocked fallback neither destroys nor overlaps another army', () => {
    const state = battlefield([[0, 1, createUnit('infantry', 1, 2)], [0, 2, createUnit('infantry', 2, 3)], [0, 3, createUnit('infantry', 1, 3)]]);
    Math.random = () => 0;
    const result = attackSquare(state, [{ col: 0, row: 1 }], { col: 0, row: 2 });
    expect(result.state.grid[2]![0]!.units[0]!.level).toBe(1);
    expect(result.attackResult.retreats).toHaveLength(0);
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
  test('computer turns finish without illegal stacks or mixed ownership', () => {
    Math.random = () => 0.25;
    let state = createBattleState(SCENARIOS[1]!);
    for (let turn = 0; turn < 24 && !checkWinCondition(state); turn++) {
      let actions = 0;
      while (actions < 40 && !checkWinCondition(state)) {
        const step = computerStep(state);
        if (!step) break;
        expect(step.state).not.toBe(state);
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
