import { expect, test } from 'bun:test';
import { armyTotals, battleReport, flagExposed, victoryReason } from '../battle-summary';
import { createInitialState, createUnit } from '../game-state';
import type { GameState, GridRow, Unit } from '../types';

function field(placements: Array<[number, number, Unit]>): GameState {
  const state = createInitialState();
  return { ...state, phase: 'playing', grid: state.grid.map((row, r) => row.map((sq, c) => ({ ...sq,
    units: placements.filter(([x, y]) => x === c && y === r).map(([, , u]) => u),
  })) as unknown as GridRow) };
}

test('army totals include reserves and reports count damage independently of the rolling log', () => {
  const unit = createUnit('infantry', 1, 3), reserve = createUnit('cavalry', 1, 2);
  const before = { ...field([[0, 0, unit]]), p1Reserve: [reserve] };
  const after = { ...field([[0, 0, { ...unit, level: 1 }]]), p1Reserve: [reserve] };
  expect(armyTotals(before, 1)).toEqual({ strength: 5, regiments: 2, reserves: 1 });
  expect(battleReport(before, after)[0]).toContain('2 figures lost, 0 regiments destroyed');
  expect(battleReport(before, after)[0]).toContain('1 regiment still in reserve');
});

test('flag warning accounts for enemy activations resetting next turn and occupied flags', () => {
  const cavalry = { ...createUnit('cavalry', 2, 3), hasMoved: true, hasAttacked: true };
  const open = field([[1, 1, cavalry], [2, 3, createUnit('artillery', 1, 2)]]);
  expect(flagExposed(open, 1)).toBe(true);
  const guarded = field([[1, 1, cavalry], [1, 0, createUnit('infantry', 1, 2)]]);
  expect(flagExposed(guarded, 1)).toBe(false);
  expect(cavalry.hasAttacked).toBe(true);
});

test('a distant infantry regiment does not trigger a false capture warning', () => {
  expect(flagExposed(field([[1, 2, createUnit('infantry', 2, 3)]]), 1)).toBe(false);
});

test('victory reason distinguishes capture, elimination and surrender', () => {
  const enemy = createUnit('infantry', 2, 2), own = createUnit('infantry', 1, 3);
  expect(victoryReason({ ...field([[1, 3, own], [0, 3, enemy]]), winner: 1 })).toContain('captured');
  expect(victoryReason({ ...field([[0, 0, own]]), winner: 1 })).toContain('eliminated');
  expect(victoryReason({ ...field([[0, 0, own], [0, 3, enemy]]), winner: 1 })).toContain('conceded');
  expect(victoryReason({ ...field([[0, 0, own], [0, 3, createUnit('artillery', 2, 2)]]), winner: 1 })).toContain('only guns left');
});

test('assault highlights count actual health removed, not overkill, and include surviving reserve veterans', async () => {
  const { assaultHighlight, battleHighlights } = await import('../battle-summary');
  const { attackSquare } = await import('../actions');
  const attacker = createUnit('infantry', 1, 5), defender = { ...createUnit('infantry', 2, 1), wounds: 30 };
  const before = field([[1, 1, attacker], [1, 2, defender]]);
  const result = attackSquare(before, [{ col: 1, row: 1 }], { col: 1, row: 2 });
  const highlight = assaultHighlight(before, result.attackResult);
  expect(highlight.damage).toBe(10);
  expect(highlight.casualties).toBe(1);
  expect(highlight.target).toBe('B3');
  const final = { ...result.state, p1Reserve: [{ ...createUnit('cavalry', 1, 2), experience: 2 }] };
  expect(battleHighlights(final, highlight)).toEqual([
    'Strongest assault: Blue army, turn 1, B3 — 10 damage, 1 figure lost.',
    'Blue veterans survived: 1 Veteran.',
  ]);
});
