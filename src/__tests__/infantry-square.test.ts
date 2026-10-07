import { describe, expect, test } from 'bun:test';
import { attackSquare, confirmHandoff, endTurn, formSquare, moveUnit, previewAttack, squareFormers } from '../actions';
import { BattleRecording, replayBattle, stateFingerprint } from '../commands';
import { createInitialState, createUnit } from '../game-state';
import { forecastAttack } from '../forecast';
import { computerStep } from '../ai';
import { getValidAttacks, getValidMoves } from '../rules';
import type { GameState, GridRow, Unit } from '../types';

function field(placements: Array<[number, number, Unit]>, actionPoints = 2): GameState {
  const state = createInitialState();
  return { ...state, phase: 'playing', actionPoints, maxActionPoints: 2, grid: state.grid.map((row, r) => row.map((sq, c) => ({ ...sq,
    units: placements.filter(([col, rr]) => col === c && rr === r).map(([, , u]) => u),
  })) as unknown as GridRow) };
}
const at = (state: GameState, id: string) => state.grid.flat().flatMap(sq => sq.units).find(u => u.id === id);
const B2 = { col: 1, row: 1 }, B3 = { col: 1, row: 2 };

describe('infantry square', () => {
  test('forming square spends one order and the musketeers’ activation', () => {
    const line = createUnit('infantry', 1, 3), second = createUnit('infantry', 1, 2), guns = createUnit('artillery', 1, 2);
    const state = field([[1, 1, line], [1, 1, second], [1, 1, guns]]);
    expect(squareFormers(state, B2).map(u => u.id)).toEqual([line.id, second.id]);
    const formed = formSquare(state, B2);
    expect(formed.actionPoints).toBe(1);
    expect(at(formed, line.id)).toMatchObject({ square: true, hasMoved: true });
    expect(at(formed, second.id)!.square).toBe(true);
    expect(at(formed, guns.id)!.square).toBeUndefined();
    expect(getValidMoves(formed, at(formed, line.id)!, B2)).toEqual([]);
    expect(formSquare(formed, B2)).toBe(formed); // Already formed.
    expect(formSquare(field([[1, 1, line]], 0), B2).actionPoints).toBe(0); // No orders left.
    expect(squareFormers(field([[1, 1, { ...line, hasMoved: true }]]), B2)).toEqual([]);
    expect(squareFormers(field([[1, 1, { ...line, hasAttacked: true }]]), B2)).toEqual([]);
  });

  test('every musketeer regiment in the stack must form, so the front one is always covered', () => {
    const fired = { ...createUnit('infantry', 1, 3), hasAttacked: true }, fresh = createUnit('infantry', 1, 2);
    expect(squareFormers(field([[1, 1, fired], [1, 1, fresh]]), B2)).toEqual([]);
    // Fresh arrivals may join musketeers already standing in square.
    const formed = { ...createUnit('infantry', 1, 3), square: true };
    expect(squareFormers(field([[1, 1, formed], [1, 1, fresh]]), B2).map(u => u.id)).toEqual([fresh.id]);
  });

  test('cavalry deal 12 less per rider and guns 10 more per gun, whatever the direction', () => {
    const target = createUnit('infantry', 2, 5);
    const charge = { ...createUnit('cavalry', 1, 2), hasMoved: true, movedSquares: 1 };
    const flank = createUnit('cavalry', 1, 2);
    const open = field([[1, 1, charge], [0, 2, flank], [1, 2, target]]);
    const formed = field([[1, 1, charge], [0, 2, flank], [1, 2, { ...target, square: true }]]);
    const sources = [B2, { col: 0, row: 2 }];
    const before = previewAttack(open, sources, B3), after = previewAttack(formed, sources, B3);
    for (const pool of after.pools) {
      expect(pool.power).toBe(before.pools.find(p => p.unitId === pool.unitId)!.power - 12);
      expect(pool.modifiers).toContain('square −12');
    }
    expect(after.roleNotes.join(' ')).toContain('cavalry deal 12 less');

    const guns = createUnit('artillery', 1, 2);
    const shell = (defender: Unit) => previewAttack(field([[1, 0, guns], [1, 2, defender]]), [{ col: 1, row: 0 }], B3).pools[0]!;
    expect(shell(target).power).toBe(20);
    expect(shell({ ...target, square: true })).toMatchObject({ power: 30, modifiers: ['square +10'] });
    // Musketeers firing at a square are unaffected.
    const muskets = (defender: Unit) => previewAttack(field([[1, 1, createUnit('infantry', 1, 2)], [1, 2, defender]]), [B2], B3).pools[0]!.power;
    expect(muskets({ ...target, square: true })).toBe(muskets(target));
  });

  test('forecast matches resolution against a square', () => {
    const state = field([[1, 0, createUnit('artillery', 1, 2)], [1, 1, createUnit('cavalry', 1, 3)], [1, 2, { ...createUnit('infantry', 2, 4), square: true }]]);
    const sources = [{ col: 1, row: 0 }, B2];
    expect(forecastAttack(state, sources, B3).unitDamage).toEqual(attackSquare(state, sources, B3).attackResult.unitDamage);
  });

  test('the square holds across turns, can fire, and breaks when it marches, advances or falls back', () => {
    const line = createUnit('infantry', 1, 3);
    const formed = formSquare(field([[1, 1, line], [2, 3, createUnit('infantry', 2, 2)]]), B2);
    const next = confirmHandoff(endTurn(confirmHandoff(endTurn(formed))));
    expect(at(next, line.id)).toMatchObject({ square: true, hasMoved: false });
    const marched = moveUnit(next, line.id, B2, { col: 0, row: 1 });
    expect(at(marched, line.id)!.square).toBeUndefined();

    const enemy = createUnit('infantry', 2, 1);
    const firing = field([[1, 1, { ...line, square: true }], [1, 2, enemy]]);
    expect(getValidAttacks(firing, B2, line.id)).toEqual([B3]);
    const won = attackSquare(firing, [B2], B3).state;
    expect(at(won, line.id)!.square).toBe(true);
    expect(at(moveUnit(won, line.id, B2, B3), line.id)!.square).toBeUndefined();

    const shelled = { ...createUnit('infantry', 2, 3), square: true };
    const broken = attackSquare(field([[1, 0, createUnit('artillery', 1, 3)], [1, 2, shelled]]), [{ col: 1, row: 0 }], B3).state;
    expect(at(broken, shelled.id)).toMatchObject({ shaken: true });
    expect(at(broken, shelled.id)!.square).toBeUndefined();
  });

  test('square orders are recorded, fingerprinted and replayed', () => {
    const line = createUnit('infantry', 1, 3);
    const state = field([[1, 0, line], [1, 3, createUnit('infantry', 2, 2)]]);
    const formed = formSquare(state, { col: 1, row: 0 });
    expect(stateFingerprint(formed)).not.toBe(stateFingerprint({ ...formed, grid: state.grid.map(row => row.map(sq => ({ ...sq,
      units: sq.units.map(u => u.id === line.id ? { ...u, hasMoved: true } : u) }))) as unknown as GridRow[], actionPoints: 1 }));
    const recording = new BattleRecording();
    recording.capture(state, formed);
    const replay = recording.export()!;
    expect(replay.commands[0]!.command).toEqual({ type: 'square', at: { col: 1, row: 0 } });
    expect(stateFingerprint(replayBattle(replay).at(-1)!)).toBe(stateFingerprint(formed));
  });

  test('the computer forms square against cavalry it cannot otherwise answer', () => {
    // Red musketeers guarding the flag face two cavalry regiments a ride away; nothing is in musket range.
    const red = createUnit('infantry', 2, 3);
    const placements: Array<[number, number, Unit]> = [[1, 3, createUnit('infantry', 2, 2)], [1, 2, red], [0, 1, createUnit('cavalry', 1, 3)], [2, 1, createUnit('cavalry', 1, 3)]];
    for (const difficulty of ['veteran', 'recruit'] as const) {
      const step = computerStep({ ...field(placements), currentPlayer: 2 }, difficulty);
      expect(step && at(step.state, red.id)!.square).toBe(true);
    }
    // Once formed, it holds while the riders remain rather than marching off.
    const holding = computerStep({ ...field(placements.map(([c, r, u]) => [c, r, u.id === red.id ? { ...u, square: true } : u])), currentPlayer: 2 }, 'recruit');
    expect(!holding || at(holding.state, red.id)!.square).toBe(true);
    // A gun battery in the column makes the square a target instead.
    const battery: Array<[number, number, Unit]> = [...placements, [1, 0, createUnit('artillery', 1, 3)], [1, 0, createUnit('artillery', 1, 3)]];
    const shelled = computerStep({ ...field(battery), currentPlayer: 2 }, 'veteran');
    expect(shelled && at(shelled.state, red.id)!.square).toBeFalsy();
  });
});
