import { describe, expect, test } from 'bun:test';
import { attackSquare, chargeApproach, moveUnits } from '../actions';
import { createInitialState, createUnit } from '../game-state';
import { getValidGroupMoves } from '../rules';
import type { GameState, GridRow, Position, Unit } from '../types';

function place(state: GameState, units: Array<[Unit, Position]>): GameState {
  return { ...state, phase: 'playing', grid: state.grid.map((row, r) => row.map((sq, c) => ({
    ...sq, units: units.filter(([, p]) => p.col === c && p.row === r).map(([u]) => u),
  })) as unknown as GridRow) };
}

describe('cavalry formations', () => {
  test('ride together on two-square and turning routes', () => {
    const a = createUnit('cavalry', 1, 2), b = createUnit('cavalry', 1, 2);
    const state = place(createInitialState(), [[a, { col: 0, row: 0 }], [b, { col: 0, row: 0 }]]);
    const moves = getValidGroupMoves(state, [a, b], { col: 0, row: 0 });
    expect(moves).toContainEqual({ col: 1, row: 1 });
    expect(moves).toContainEqual({ col: 0, row: 2 });
    const moved = moveUnits(state, [a.id, b.id], { col: 0, row: 0 }, { col: 1, row: 1 });
    expect(moved.grid[1]![1]!.units.map(u => u.movedSquares)).toEqual([2, 2]);
  });

  test('mixed formations still march one square', () => {
    const a = createUnit('cavalry', 1, 2), b = createUnit('infantry', 1, 2);
    const state = place(createInitialState(), [[a, { col: 0, row: 0 }], [b, { col: 0, row: 0 }]]);
    const moves = getValidGroupMoves(state, [a, b], { col: 0, row: 0 });
    expect(moves.every(m => m.col + m.row === 1)).toBe(true);
  });
});

describe('ride and charge', () => {
  test('finds a one-square approach and the charge then resolves', () => {
    const rider = createUnit('cavalry', 1, 2), enemy = createUnit('infantry', 2, 2);
    const state = place(createInitialState(), [[rider, { col: 0, row: 0 }], [enemy, { col: 1, row: 1 }]]);
    const charge = chargeApproach(state, [rider.id], { col: 0, row: 0 }, { col: 1, row: 1 });
    expect(charge).not.toBeNull();
    expect([{ col: 1, row: 0 }, { col: 0, row: 1 }]).toContainEqual(charge!.via);
    const result = attackSquare(charge!.moved, [charge!.via], { col: 1, row: 1 }, [rider.id]);
    expect(result.attackResult.attackerIds).toEqual([rider.id]);
    expect(result.attackResult.bonuses).toContain('cavalry-charge');
    expect(result.state.actionPoints).toBe(state.actionPoints - 1);
  });

  test('prefers an open approach over woods, which block the charge bonus', () => {
    const rider = createUnit('cavalry', 1, 2), enemy = createUnit('infantry', 2, 2);
    let state = place(createInitialState(), [[rider, { col: 0, row: 0 }], [enemy, { col: 1, row: 1 }]]);
    state = { ...state, grid: state.grid.map(row => row.map(sq => sq.position.col === 0 && sq.position.row === 1
      ? { ...sq, terrain: 'woods' as const } : sq)) as unknown as GridRow[] };
    expect(chargeApproach(state, [rider.id], { col: 0, row: 0 }, { col: 1, row: 1 })?.via).toEqual({ col: 1, row: 0 });
  });

  test('is unavailable for infantry, without orders, or beyond one ride', () => {
    const rider = createUnit('cavalry', 1, 2), foot = createUnit('infantry', 1, 2), enemy = createUnit('infantry', 2, 2);
    const state = place(createInitialState(), [[rider, { col: 0, row: 0 }], [foot, { col: 2, row: 0 }], [enemy, { col: 1, row: 1 }]]);
    expect(chargeApproach(state, [foot.id], { col: 2, row: 0 }, { col: 1, row: 1 })).toBeNull();
    expect(chargeApproach({ ...state, actionPoints: 0 }, [rider.id], { col: 0, row: 0 }, { col: 1, row: 1 })).toBeNull();
    expect(chargeApproach(state, [rider.id], { col: 0, row: 0 }, { col: 2, row: 3 })).toBeNull();
  });

  test('a riding charge joins supporting regiments already in range in one order', () => {
    const rider = createUnit('cavalry', 1, 2), foot = createUnit('infantry', 1, 2), enemy = createUnit('infantry', 2, 2);
    const state = place(createInitialState(), [[rider, { col: 0, row: 0 }], [foot, { col: 2, row: 1 }], [enemy, { col: 1, row: 1 }]]);
    const charge = chargeApproach(state, [rider.id], { col: 0, row: 0 }, { col: 1, row: 1 }, { squares: [{ col: 2, row: 1 }], ids: [foot.id] });
    expect(charge).not.toBeNull();
    const result = attackSquare(charge!.moved, [charge!.via, { col: 2, row: 1 }], { col: 1, row: 1 }, [foot.id, rider.id]);
    expect([...result.attackResult.attackerIds].sort()).toEqual([foot.id, rider.id].sort());
    expect(result.state.actionPoints).toBe(state.actionPoints - 1);
  });
});
