import { describe, expect, test } from 'bun:test';
import { attackSquare, previewAttack, endTurn, confirmHandoff, checkWinCondition, moveUnit } from '../actions';
import { createBattleState, createInitialState, createUnit } from '../game-state';
import { forecastAttack } from '../forecast';
import { computerStep } from '../ai';
import { getValidMoves } from '../rules';
import { SCENARIOS } from '../types';
import type { GridRow, Square, Unit } from '../types';

function field(placements: Array<[number, number, Unit]>, terrain: Array<[number, number, Square['terrain']]> = []) {
  const state = createInitialState();
  return { ...state, phase: 'playing' as const, grid: state.grid.map((row, r) => row.map((sq, c) => ({ ...sq,
    units: placements.filter(([col, rr]) => col === c && rr === r).map(([, , u]) => u),
    terrain: terrain.find(([col, rr]) => col === c && rr === r)?.[2],
  })) as unknown as GridRow) };
}

describe('terrain and exact forecasts', () => {
  test('scenario terrain is symmetric under a half turn', () => {
    for (const scenario of SCENARIOS) {
      const state = createBattleState(scenario);
      for (const sq of state.grid.flat()) expect(sq.terrain).toBe(state.grid[3 - sq.position.row]![2 - sq.position.col]!.terrain);
    }
  });
  test('hill artillery and woods cover combine in both forecast and actual rolls', () => {
    const units: Array<[number, number, Unit]> = [[0, 0, createUnit('artillery', 1, 2)], [0, 2, createUnit('infantry', 2, 5)]];
    const hill = field(units, [[0, 0, 'hill']]);
    const woods = field(units, [[0, 0, 'hill'], [0, 2, 'woods']]);
    expect(previewAttack(hill, [{ col: 0, row: 0 }], { col: 0, row: 2 }).pools[0]!.threshold).toBe(24);
    expect(previewAttack(woods, [{ col: 0, row: 0 }], { col: 0, row: 2 }).pools[0]!.threshold).toBe(20);
    expect(attackSquare(hill, [{ col: 0, row: 0 }], { col: 0, row: 2 }, undefined, () => 0.54).attackResult.hits).toBe(2);
    expect(attackSquare(woods, [{ col: 0, row: 0 }], { col: 0, row: 2 }, undefined, () => 0.54).attackResult.hits).toBe(0);
  });
  test('woods reduce musketeer accuracy while hills do not boost musketeers', () => {
    const state = field([[0, 1, createUnit('infantry', 1, 3)], [0, 2, createUnit('infantry', 2, 3)]], [[0, 1, 'hill'], [0, 2, 'woods']]);
    expect(previewAttack(state, [{ col: 0, row: 1 }], { col: 0, row: 2 }).threshold).toBe(12);
  });
  test('two 40% shots against three strength yield 16% fallback', () => {
    const state = field([[0, 1, createUnit('infantry', 1, 2)], [0, 2, createUnit('infantry', 2, 3)]]);
    const forecast = forecastAttack(state, [{ col: 0, row: 1 }], { col: 0, row: 2 });
    expect(forecast.fallbackChancePct).toBeCloseTo(16);
    expect(forecast.expectedCasualties).toBeCloseTo(0.8);
    expect(forecast.casualtyRange).toEqual([0, 2]);
    expect(forecast.eliminationChancePct).toBe(0);
  });
  test('damage allocation includes destroyed regiments and excludes blocked retreats', () => {
    const units: Array<[number, number, Unit]> = [[0, 1, createUnit('infantry', 1, 2)], [0, 2, createUnit('infantry', 2, 1)], [0, 2, createUnit('infantry', 2, 3)]];
    const open = forecastAttack(field(units), [{ col: 0, row: 1 }], { col: 0, row: 2 });
    // Both hits must happen, and both must pick the larger regiment: .4² × .5².
    expect(open.fallbackChancePct).toBeCloseTo(4);
    const blocked = forecastAttack(field([...units, [0, 3, createUnit('infantry', 1, 1)]]), [{ col: 0, row: 1 }], { col: 0, row: 2 });
    expect(blocked.fallbackChancePct).toBe(0);
    expect(blocked.fallbackOpen).toBe(false);
  });
  test('casualty counts cap at defender health and forecasting does not roll dice', () => {
    const state = field([[0, 1, createUnit('infantry', 1, 5)], [0, 2, createUnit('infantry', 2, 1)]]);
    const original = Math.random;
    Math.random = () => { throw new Error('Forecast consumed a combat roll'); };
    try {
      const forecast = forecastAttack(state, [{ col: 0, row: 1 }], { col: 0, row: 2 });
      expect(forecast.casualtyRange[1]).toBe(1);
      expect(forecast.expectedCasualties).toBeCloseTo(1 - 0.6 ** 5);
      expect(forecast.fallbackChancePct).toBe(0);
    } finally { Math.random = original; }
  });
});

describe('opponent lookahead', () => {
  test('a small volley preserves field guns for the second attack order', () => {
    const musketeers = createUnit('infantry', 1, 5), guns = createUnit('artillery', 1, 5);
    const state = field([[1, 1, musketeers], [1, 0, guns], [1, 2, createUnit('infantry', 2, 1)], [1, 3, createUnit('infantry', 2, 3)]]);
    const original = Math.random;
    let calls = 0; Math.random = () => { calls++; return 0; };
    try {
      const chosen = computerStep(state)!;
      expect(chosen.attackResult?.attackerIds).toEqual([musketeers.id]);
      expect(chosen.state.grid[0]![1]!.units[0]!.hasAttacked).toBe(false);
      expect(calls).toBe(6); // Five real shot rolls and one real casualty allocation.
    } finally { Math.random = original; }
  });
  test('simulations do not consume live dice when choosing a maneuver', () => {
    const state = field([[1, 0, createUnit('infantry', 1, 3)], [0, 0, createUnit('artillery', 1, 3)], [1, 2, createUnit('cavalry', 2, 3)], [2, 3, createUnit('infantry', 2, 3)]]);
    const original = Math.random;
    let calls = 0; Math.random = () => { calls++; return 0.5; };
    try {
      const chosen = computerStep(state);
      expect(chosen).not.toBeNull();
      expect(chosen!.attackResult).toBeUndefined();
      expect(calls).toBe(0);
      const reply = confirmHandoff(endTurn(chosen!.state));
      for (const sq of reply.grid.flat()) for (const unit of sq.units.filter(u => u.owner === reply.currentPlayer)) {
        for (const to of getValidMoves(reply, unit, sq.position)) expect(checkWinCondition(moveUnit(reply, unit.id, sq.position, to))).not.toBe(reply.currentPlayer);
      }
    } finally { Math.random = original; }
  });
});
