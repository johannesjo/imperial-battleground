import { describe, expect, test } from 'bun:test';
import { attackSquare, chargeApproach, moveUnit, moveUnits, planRides } from '../actions';
import { BattleRecording, replayBattle } from '../commands';
import { createInitialState, createUnit } from '../game-state';
import { getValidGroupMoves } from '../rules';
import { MOMENTUM_ORDERS } from '../types';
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
    // The musketeers hold with one figure and fire back at the riders.
    expect(result.attackResult.returnFire).toEqual([expect.objectContaining({ unitId: rider.id, healthDamage: 12, damage: 0 })]);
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
    // Clearing the tile earns the momentum order back.
    expect(result.attackResult.momentum).toBe(true);
    expect(result.state.actionPoints).toBe(state.actionPoints - 1 + MOMENTUM_ORDERS);
  });

  test('cavalry from several squares each ride one square and attack together in one order', () => {
    const a = createUnit('cavalry', 1, 2), b = createUnit('cavalry', 1, 2), enemy = createUnit('infantry', 2, 4);
    const state = place(createInitialState(), [[a, { col: 0, row: 0 }], [b, { col: 2, row: 2 }], [enemy, { col: 1, row: 1 }]]);
    const plan = planRides(state, [{ ids: [a.id], from: { col: 0, row: 0 } }, { ids: [b.id], from: { col: 2, row: 2 } }], { col: 1, row: 1 });
    expect(plan?.rides).toHaveLength(2);
    // Replays record one move per step, so the rides are applied and recorded one after another.
    const recording = new BattleRecording();
    let current = state;
    for (const ride of plan!.rides) {
      const next = moveUnit(current, ride.ids[0]!, ride.from, ride.via);
      recording.capture(current, next);
      current = next;
    }
    const result = attackSquare(current, plan!.squares, { col: 1, row: 1 }, plan!.ids);
    recording.capture(current, result.state, result.attackResult);
    expect([...result.attackResult.attackerIds].sort()).toEqual([a.id, b.id].sort());
    // Clearing the tile earns the momentum order back.
    expect(result.attackResult.momentum).toBe(true);
    expect(result.state.actionPoints).toBe(state.actionPoints - 1 + MOMENTUM_ORDERS);
    expect(replayBattle(JSON.parse(JSON.stringify(recording.export())))).toHaveLength(4);
  });

  test('cavalry in one square can split between approach squares when the whole group does not fit', () => {
    const riders = [1, 2, 3].map(() => createUnit('cavalry', 1, 2));
    const left = createUnit('infantry', 1, 2), right = createUnit('infantry', 1, 2), enemy = createUnit('infantry', 2, 5);
    const state = place(createInitialState(), [...riders.map(r => [r, { col: 0, row: 0 }] as [Unit, Position]),
      [left, { col: 1, row: 0 }], [right, { col: 0, row: 1 }], [enemy, { col: 1, row: 1 }]]);
    const plan = planRides(state, [{ ids: riders.map(r => r.id), from: { col: 0, row: 0 } }], { col: 1, row: 1 }, undefined, true);
    expect(plan?.rides.flatMap(r => r.ids).sort()).toEqual(riders.map(r => r.id).sort());
    expect(new Set(plan!.rides.map(r => `${r.via.col},${r.via.row}`)).size).toBe(2);
  });
});
