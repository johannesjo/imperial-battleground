import { describe, expect, test } from 'bun:test';
import { attackSquare, moveSelection } from '../actions';
import { selectionMoves } from '../assault-plan';
import { BattleRecording, replayBattle } from '../commands';
import { forecastMove } from '../forecast';
import { createInitialState, createUnit } from '../game-state';
import type { GameState, GridRow, Position, Unit } from '../types';

function field(placements: Array<[number, number, Unit]>): GameState {
  const state = createInitialState();
  return { ...state, phase: 'playing' as const, grid: state.grid.map((row, r) => row.map((sq, c) => ({ ...sq,
    units: placements.filter(([col, rr]) => col === c && rr === r).map(([, , u]) => u),
  })) as unknown as GridRow) };
}
const at = (state: GameState, pos: Position) => state.grid[pos.row]![pos.col]!.units.map(u => u.id);

describe('moving a selection together', () => {
  test('victors on two tiles advance into the cleared tile together, and the move replays', () => {
    const a = createUnit('infantry', 1, 5), b = createUnit('infantry', 1, 5), defender = createUnit('infantry', 2, 2);
    const target = { col: 0, row: 2 }, squares = [{ col: 0, row: 1 }, { col: 1, row: 2 }];
    let state = field([[0, 1, a], [1, 2, b], [0, 2, defender], [2, 3, createUnit('infantry', 2, 4)]]);
    const recording = new BattleRecording();
    const attack = attackSquare(state, squares, target, [a.id, b.id]);
    recording.capture(state, attack.state, attack.attackResult);
    expect([...attack.attackResult.advanceIds ?? []].sort()).toEqual([a.id, b.id].sort());
    state = attack.state;
    expect(selectionMoves(state, [a.id, b.id], squares)).toEqual([target]);
    expect(forecastMove(state, [a.id, b.id], squares, target)?.notes).toEqual(['Advance into the cleared tile. It cannot attack again this turn.']);
    const moved = moveSelection(state, [a.id, b.id], squares, target);
    expect(at(moved, target).sort()).toEqual([a.id, b.id].sort());
    recording.capture(state, moved);
    expect(replayBattle(recording.export()).at(-1)).toEqual(moved);
  });

  test('a victor and a fresh regiment on one tile can both move into the cleared tile', () => {
    const victor = createUnit('infantry', 1, 5), fresh = createUnit('infantry', 1, 3), defender = createUnit('infantry', 2, 2);
    const from = { col: 0, row: 1 }, target = { col: 0, row: 2 };
    let state = field([[0, 1, victor], [0, 1, fresh], [0, 2, defender], [2, 3, createUnit('infantry', 2, 4)]]);
    state = attackSquare(state, [from], target, [victor.id]).state;
    expect(selectionMoves(state, [victor.id, fresh.id], [from])).toEqual([target]);
    const recording = new BattleRecording();
    const moved = moveSelection(state, [victor.id, fresh.id], [from], target);
    expect(at(moved, target).sort()).toEqual([victor.id, fresh.id].sort());
    recording.capture(state, moved);
    expect(replayBattle(recording.export()).at(-1)).toEqual(moved);
  });

  test('fresh regiments on different tiles may march to a shared tile, but never overfill it', () => {
    const a = createUnit('infantry', 1, 3), b = createUnit('infantry', 1, 3), c = createUnit('infantry', 1, 3);
    const state = field([[0, 0, a], [2, 0, b], [1, 1, c], [1, 3, createUnit('infantry', 2, 4)]]);
    expect(selectionMoves(state, [a.id, b.id], [{ col: 0, row: 0 }, { col: 2, row: 0 }])).toEqual([{ col: 1, row: 0 }]);
    const crowded = field([[0, 0, a], [2, 0, b], [1, 0, c], [1, 0, createUnit('infantry', 1, 3)], [1, 3, createUnit('infantry', 2, 4)]]);
    expect(selectionMoves(crowded, [a.id, b.id], [{ col: 0, row: 0 }, { col: 2, row: 0 }])).toEqual([]);
    expect(moveSelection(crowded, [a.id, b.id], [{ col: 0, row: 0 }, { col: 2, row: 0 }], { col: 1, row: 0 })).toBe(crowded);
  });

  test('a selection reaching the enemy flag stops at the winning step, so the order still records', () => {
    const a = createUnit('infantry', 1, 3), b = createUnit('infantry', 1, 3);
    const squares = [{ col: 0, row: 3 }, { col: 1, row: 2 }], flag = { col: 1, row: 3 };
    const state = field([[0, 3, a], [1, 2, b], [2, 0, createUnit('infantry', 2, 3)]]);
    expect(selectionMoves(state, [a.id, b.id], squares)).toContainEqual(flag);
    const moved = moveSelection(state, [a.id, b.id], squares, flag);
    expect(at(moved, flag)).toEqual([a.id]);
    const recording = new BattleRecording();
    expect(() => recording.capture(state, { ...moved, phase: 'game-over', winner: 1 })).not.toThrow();
  });
});
