import { expect, test } from 'bun:test';
import { forecastAttack } from '../forecast';
import { assaultFeedback, selectionFeedback } from '../feedback';
import { createInitialState, createUnit, lineRegiments } from '../game-state';
import type { GameState, GridRow, Unit } from '../types';

function field(placements: Array<[number, number, Unit]>): GameState {
  const state = createInitialState();
  return { ...state, phase: 'playing', currentPlayer: 1, actionPoints: 3, grid: state.grid.map((row, r) => row.map((sq, c) => ({ ...sq,
    units: placements.filter(([x, y]) => x === c && y === r).map(([, , u]) => u),
  })) as unknown as GridRow) };
}

const blue = () => [createUnit('infantry', 1, 3), createUnit('infantry', 1, 3), createUnit('infantry', 1, 3)];

test('an assault that leaves the enemy only guns says it wins the battle', () => {
  const attackers = blue(), last = createUnit('infantry', 2, 1);
  const state = field([...attackers.map(u => [0, 1, u] as [number, number, Unit]), [0, 2, last], [2, 3, createUnit('artillery', 2, 2)]]);
  const ids = attackers.map(u => u.id);
  expect(forecastAttack(state, [{ col: 0, row: 1 }], { col: 0, row: 2 }, ids).decides).toBe(1);
  const feedback = assaultFeedback(state, [{ col: 0, row: 1 }], { col: 0, row: 2 }, ids);
  expect(feedback.summary).toStartWith('Wins the battle · ');
  expect(feedback.reasons[0]).toContain('left with only guns');
});

test('an assault on the enemy\'s last line regiment that leaves it standing points that out', () => {
  const attacker = createUnit('infantry', 1, 1), last = { ...createUnit('infantry', 2, 3), level: 3 };
  const state = field([[0, 1, attacker], [0, 2, last], [2, 3, createUnit('artillery', 2, 2)]]);
  const feedback = assaultFeedback(state, [{ col: 0, row: 1 }], { col: 0, row: 2 }, [attacker.id]);
  expect(forecastAttack(state, [{ col: 0, row: 1 }], { col: 0, row: 2 }, [attacker.id]).decides).toBeNull();
  expect(feedback.reasons.some(r => r.includes("Red army's last regiment that isn't a gun"))).toBe(true);
});

test('selecting the last regiment that isn\'t a gun warns that losing it loses the battle', () => {
  const line = createUnit('infantry', 1, 3), gun = createUnit('artillery', 1, 2);
  const state = field([[1, 1, line], [0, 0, gun], [2, 3, createUnit('infantry', 2, 3)]]);
  expect(lineRegiments(state, 1).map(u => u.id)).toEqual([line.id]);
  expect(selectionFeedback(state, [line], [{ col: 1, row: 1 }]).summary).toStartWith('Last regiment that isn\'t a gun');
  expect(selectionFeedback(state, [gun], [{ col: 0, row: 0 }]).summary).not.toContain('Last regiment');
  const backed = field([[1, 1, line], [0, 0, createUnit('cavalry', 1, 2)]]);
  expect(selectionFeedback(backed, [line], [{ col: 1, row: 1 }]).summary).not.toContain('Last regiment');
});
