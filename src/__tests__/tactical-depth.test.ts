import { describe, expect, test } from 'bun:test';
import { attackSquare, previewAttack, endTurn, confirmHandoff, checkWinCondition, moveUnit } from '../actions';
import { createBattleState, createInitialState, createUnit } from '../game-state';
import { forecastAttack } from '../forecast';
import { computerStep } from '../ai';
import { getValidMoves } from '../rules';
import { SCENARIOS } from '../types';
import type { GameState, GridRow, Square, Unit } from '../types';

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
  test('hill artillery and woods cover combine in both forecast and actual attacks', () => {
    const units: Array<[number, number, Unit]> = [[0, 0, createUnit('artillery', 1, 2)], [0, 2, createUnit('infantry', 2, 5)]];
    const hill = field(units, [[0, 0, 'hill']]);
    const woods = field(units, [[0, 0, 'hill'], [0, 2, 'woods']]);
    expect(previewAttack(hill, [{ col: 0, row: 0 }], { col: 0, row: 2 }).pools[0]!.power).toBe(24);
    expect(previewAttack(woods, [{ col: 0, row: 0 }], { col: 0, row: 2 }).pools[0]!.power).toBe(20);
    expect(attackSquare(hill, [{ col: 0, row: 0 }], { col: 0, row: 2 }).attackResult.damagePoints).toBe(48);
    expect(attackSquare(woods, [{ col: 0, row: 0 }], { col: 0, row: 2 }).attackResult.damagePoints).toBe(40);
  });
  test('woods reduce musketeer damage while hills do not boost musketeers', () => {
    const state = field([[0, 1, createUnit('infantry', 1, 3)], [0, 2, createUnit('infantry', 2, 3)]], [[0, 1, 'hill'], [0, 2, 'woods']]);
    expect(previewAttack(state, [{ col: 0, row: 1 }], { col: 0, row: 2 }).power).toBe(12);
  });
  test('forecasts exactly match resolution including wounds and blocked retreats', () => {
    const defender = { ...createUnit('infantry', 2, 3), wounds: 8 };
    for (const blocked of [false, true]) {
      const units: Array<[number, number, Unit]> = [[0, 1, createUnit('infantry', 1, 5)], [0, 2, defender]];
      if (blocked) units.push([0, 3, createUnit('infantry', 1, 1)]);
      const state = field(units);
      const forecast = forecastAttack(state, [{ col: 0, row: 1 }], { col: 0, row: 2 });
      const result = attackSquare(state, [{ col: 0, row: 1 }], { col: 0, row: 2 });
      expect(forecast.unitDamage).toEqual(result.attackResult.unitDamage);
      expect(forecast.healthDamage).toBe(80);
      expect(forecast.casualties).toBe(2);
      expect(forecast.retreatCount).toBe(blocked ? 0 : 1);
      expect(forecast.retreats).toEqual(result.attackResult.retreats ?? []);
    }
  });
  test('repeated attacks retain partial wounds without RNG or mutating the original', () => {
    const defender = createUnit('infantry', 2, 2);
    const initial = field([[0, 1, createUnit('infantry', 1, 1)], [0, 2, defender]]);
    const original = Math.random; Math.random = () => { throw Error('Unexpected RNG'); };
    try {
      let state: GameState = initial;
      for (let i = 0; i < 3; i++) {
        const forecast = forecastAttack(state, [{ col: 0, row: 1 }], { col: 0, row: 2 });
        const result = attackSquare(state, [{ col: 0, row: 1 }], { col: 0, row: 2 });
        expect(result.attackResult.unitDamage).toEqual(forecast.unitDamage);
        state = confirmHandoff(endTurn(confirmHandoff(endTurn(result.state))));
      }
      expect(state.grid[2]![0]!.units[0]).toMatchObject({ level: 1, wounds: 8 });
      expect(initial.grid[2]![0]!.units[0]).toEqual(defender);
      expect(defender.wounds).toBeUndefined();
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
      expect(calls).toBe(0);
    } finally { Math.random = original; }
  });
  test('maneuver lookahead uses no RNG and prevents an immediate flag capture', () => {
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
