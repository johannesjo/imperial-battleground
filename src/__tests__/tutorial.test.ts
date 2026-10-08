import { describe, expect, test } from 'bun:test';
import { attackSquare, checkWinCondition, moveUnit, planRides } from '../actions';
import { getSquare } from '../game-state';
import { getValidAttacks, getValidMoves } from '../rules';
import { drillField, passEnemyTurn, TUTORIAL } from '../tutorial';
import type { AttackResult, GameState, Position } from '../types';

const at = (name: string): Position => ({ col: name.charCodeAt(0) - 65, row: Number(name.slice(1)) - 1 });
const ids = (state: GameState, ...squares: string[]) => squares.flatMap(s => getSquare(state, at(s))!.units.filter(u => u.owner === 1).map(u => u.id));
const lesson = (title: string) => TUTORIAL.find(l => l.title === title)!;
function assault(state: GameState, from: string[], target: string) {
  return attackSquare(state, from.map(at), at(target), ids(state, ...from));
}

describe('tutorial drills', () => {
  test('drill fields place regiments on named tiles and start in play', () => {
    const state = drillField([['cavalry', 1, 2, 'A1'], ['infantry', 2, 3, 'B4']]);
    expect(state.phase).toBe('playing');
    expect(state.currentPlayer).toBe(1);
    expect(getSquare(state, at('A1'))!.units[0]).toMatchObject({ type: 'cavalry', owner: 1, level: 2 });
    expect(getSquare(state, at('B4'))!.units[0]).toMatchObject({ type: 'infantry', owner: 2, level: 3 });
  });

  test('no drill starts won, and every drill has something to do', () => {
    for (const { setup } of TUTORIAL) {
      const state = setup();
      expect(checkWinCondition(state)).toBeNull();
      expect(state.grid.flat().some(sq => sq.units.some(u => u.owner === 1 && getValidMoves(state, u, sq.position).length))).toBe(true);
    }
  });

  test('the march drill completes by moving forward', () => {
    const state = lesson('March').setup();
    const moved = moveUnit(state, ids(state, 'B1')[0]!, at('B1'), at('B2'));
    expect(lesson('March').done!(state, [])).toBe(false);
    expect(lesson('March').done!(moved, [])).toBe(true);
  });

  test('the musket drill completes with a volley that does not end the battle', () => {
    const { state, attackResult } = assault(lesson('Musketeers fire').setup(), ['B2'], 'B3');
    expect(attackResult.damagePoints).toBe(48);
    expect(lesson('Musketeers fire').done!(state, [attackResult])).toBe(true);
    expect(checkWinCondition(state)).toBeNull();
  });

  test('the cavalry drill completes with a ride and charge', () => {
    const start = lesson('Cavalry charge').setup();
    const plan = planRides(start, [{ ids: ids(start, 'A1'), from: at('A1') }], at('A3'))!;
    expect(plan).not.toBeNull();
    const { attackResult } = attackSquare(plan.moved, plan.squares, at('A3'), plan.ids);
    expect(attackResult.bonuses).toContain('cavalry-charge');
    expect(lesson('Cavalry charge').done!(plan.moved, [attackResult])).toBe(true);
  });

  test('the gun drill bombards at range two and the target falls back', () => {
    const { state, attackResult } = assault(lesson('Field guns').setup(), ['B1'], 'B3');
    expect(attackResult.damagePoints).toBe(40);
    expect(attackResult.retreats?.length).toBe(1);
    expect(lesson('Field guns').done!(state, [attackResult])).toBe(true);
    const wrongRange: AttackResult = { ...attackResult, targetSquare: at('B4') };
    expect(lesson('Field guns').done!(state, [wrongRange])).toBe(false);
  });

  test('the flanking drill needs attackers from several tiles', () => {
    const start = lesson('Flanking').setup();
    const single = assault(start, ['B2'], 'B3');
    expect(lesson('Flanking').done!(single.state, [single.attackResult])).toBe(false);
    const { state, attackResult } = assault(start, ['A3', 'B2', 'C3'], 'B3');
    expect(attackResult.bonuses).toContain('flanking-3');
    expect(lesson('Flanking').done!(state, [attackResult])).toBe(true);
    expect(checkWinCondition(state)).toBeNull();
  });

  test('the combined arms drill needs two troop types', () => {
    const start = lesson('Combined arms').setup();
    const { state, attackResult } = assault(start, ['B2'], 'B3');
    expect(attackResult.bonuses).toContain('combined-arms-2');
    expect(lesson('Combined arms').done!(state, [attackResult])).toBe(true);
    const guns = attackSquare(start, [at('B1')], at('B3'), ids(start, 'B1'));
    expect(lesson('Combined arms').done!(guns.state, [guns.attackResult])).toBe(false);
  });

  test('the final drill can be won by breaking the line, advancing and taking the flag', () => {
    const start = lesson('Take the flag').setup();
    const plan = planRides(start, [{ ids: ids(start, 'C2'), from: at('C2') }], at('B3'),
      { squares: [at('B1'), at('A3')], ids: ids(start, 'B1', 'A3') })!;
    const { state: broken, attackResult } = attackSquare(plan.moved, plan.squares, at('B3'), plan.ids);
    expect(getSquare(broken, at('B3'))!.units).toHaveLength(0);
    expect(attackResult.advanceIds?.length).toBeGreaterThan(0);
    const advancer = attackResult.advanceIds![0]!;
    const from = plan.squares.find(p => getSquare(broken, p)!.units.some(u => u.id === advancer))!;
    const advanced = moveUnit(broken, advancer, from, at('B3'));
    const next = passEnemyTurn(advanced);
    expect(next).toMatchObject({ currentPlayer: 1, phase: 'playing', actionPoints: 2 });
    const won = moveUnit(next, advancer, at('B3'), at('B4'));
    expect(checkWinCondition(won)).toBe(1);
    expect(lesson('Take the flag').done!({ ...won, winner: 1 }, [])).toBe(true);
  });

  test('Red never acts when the turn passes in a drill', () => {
    const start = lesson('Musketeers fire').setup();
    const next = passEnemyTurn(start);
    expect(next.grid).toEqual(start.grid);
    expect(getValidAttacks(next, at('B2')).length).toBe(1);
  });
});
