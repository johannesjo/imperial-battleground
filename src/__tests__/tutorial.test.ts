import { describe, expect, test } from 'bun:test';
import { attackSquare, checkWinCondition, confirmHandoff, formSquare, moveUnit, planRides } from '../actions';
import { getSquare } from '../game-state';
import { coachGuidance, drillField, passEnemyTurn, tile, TUTORIAL } from '../tutorial';
import type { TutorialView } from '../tutorial';
import type { AttackResult, GameState } from '../types';

const ids = (state: GameState, ...squares: string[]) => squares.flatMap(s => getSquare(state, tile(s))!.units.filter(u => u.owner === 1).map(u => u.id));
const lesson = (title: string) => TUTORIAL.find(l => l.title === title)!;
const view = (state: GameState, rest: Partial<Omit<TutorialView, 'state'>> = {}): TutorialView =>
  ({ state, attacks: [], selected: [], target: null, move: null, ...rest });
const guide = (title: string, v: TutorialView) => coachGuidance(lesson(title), v);
function assault(state: GameState, from: string[], target: string) {
  return attackSquare(state, from.map(tile), tile(target), ids(state, ...from));
}

describe('tutorial drills', () => {
  test('drill fields place regiments on named tiles and start in play', () => {
    const state = drillField([['cavalry', 1, 2, 'A1'], ['infantry', 2, 3, 'B4']], { terrain: { C1: 'hill' } });
    expect(state).toMatchObject({ phase: 'playing', currentPlayer: 1, actionPoints: 2 });
    expect(getSquare(state, tile('A1'))!.units[0]).toMatchObject({ type: 'cavalry', owner: 1, level: 2 });
    expect(getSquare(state, tile('B4'))!.units[0]).toMatchObject({ type: 'infantry', owner: 2, level: 3 });
    expect(getSquare(state, tile('C1'))!.terrain).toBe('hill');
  });

  test('no drill starts won or done, and each starts by pointing at something', () => {
    for (const l of TUTORIAL) {
      const state = l.setup();
      expect(checkWinCondition(state)).toBeNull();
      const g = coachGuidance(l, view(state));
      expect(g.done).toBe(false);
      expect((g.tiles?.length ?? 0) + (g.units?.length ?? 0) > 0 || g.reserve).toBe(true);
    }
  });

  test('a finished drill stays finished', () => {
    const state = lesson('First volley').setup();
    expect(coachGuidance(lesson('First volley'), view(state), true)).toMatchObject({ done: true, text: lesson('First volley').success });
  });

  test('the musket drill walks through target, attackers and launch', () => {
    const state = lesson('First volley').setup();
    const id = ids(state, 'B2')[0]!;
    expect(guide('First volley', view(state)).tiles).toEqual([tile('B3')]);
    expect(guide('First volley', view(state, { target: tile('B3') })).units).toEqual([id]);
    expect(guide('First volley', view(state, { target: tile('B3'), selected: [id] })).control).toBe('launch');
    const { state: after, attackResult } = assault(state, ['B2'], 'B3');
    expect(attackResult.damagePoints).toBe(48);
    expect(guide('First volley', view(after, { attacks: [attackResult] })).done).toBe(true);
    expect(checkWinCondition(after)).toBeNull();
  });

  test('the square drill selects the musketeers, then forms square, and offers undo after a march', () => {
    const state = lesson('Form square').setup();
    const id = ids(state, 'B2')[0]!;
    expect(guide('Form square', view(state)).units).toEqual([id]);
    expect(guide('Form square', view(state, { selected: [id] }))).toMatchObject({ control: 'square', tiles: [tile('B2')] });
    expect(guide('Form square', view(formSquare(state, tile('B2'))))).toMatchObject({ done: true });
    const marched = moveUnit(state, id, tile('B2'), tile('A2'));
    expect(guide('Form square', view(marched))).toMatchObject({ control: 'undo' });
    // Once the turn has passed they can form square where they stand.
    expect(guide('Form square', view(passEnemyTurn(marched), { selected: [id] }))).toMatchObject({ control: 'square', tiles: [tile('A2')] });
    // Aiming at the riders first hides Form square: the coach says to cancel.
    expect(guide('Form square', view(state, { target: tile('B4'), selected: [id] })).text).toMatch(/Cancel/);
  });

  test('the musket drill offers undo when the musketeers march away', () => {
    const state = lesson('First volley').setup();
    const moved = moveUnit(state, ids(state, 'B2')[0]!, tile('B2'), tile('A2'));
    expect(guide('First volley', view(moved))).toMatchObject({ control: 'undo' });
  });

  test('the cavalry drill completes with a ride and charge, and catches a two-tile ride', () => {
    const start = lesson('Charge!').setup();
    const plan = planRides(start, [{ ids: ids(start, 'A1'), from: tile('A1') }], tile('A3'))!;
    const { attackResult } = attackSquare(plan.moved, plan.squares, tile('A3'), plan.ids);
    expect(attackResult.bonuses).toContain('cavalry-charge');
    expect(guide('Charge!', view(plan.moved, { attacks: [attackResult] })).done).toBe(true);
    const galloped = moveUnit(start, ids(start, 'A1')[0]!, tile('A1'), tile('C1'));
    expect(guide('Charge!', view(galloped))).toMatchObject({ control: 'undo' });
  });

  test('the gun drill bombards at range two and the target falls back', () => {
    const { state, attackResult } = assault(lesson('Big guns').setup(), ['B1'], 'B3');
    expect(attackResult.damagePoints).toBe(40);
    expect(attackResult.retreats?.length).toBe(1);
    expect(guide('Big guns', view(state, { attacks: [attackResult] })).done).toBe(true);
    const wrongRange: AttackResult = { ...attackResult, targetSquare: tile('B4') };
    expect(guide('Big guns', view(state, { attacks: [wrongRange] })).done).toBe(false);
  });

  test('the final drill guides the break, the advance, the turn and the capture', () => {
    const title = 'Seize the flag';
    const start = lesson(title).setup();
    expect(guide(title, view(start)).tiles).toEqual([tile('B3')]);
    const plan = planRides(start, [{ ids: ids(start, 'C2'), from: tile('C2') }], tile('B3'),
      { squares: [tile('B1'), tile('A3')], ids: ids(start, 'B1', 'A3') })!;
    const { state: broken, attackResult } = attackSquare(plan.moved, plan.squares, tile('B3'), plan.ids);
    expect(getSquare(broken, tile('B3'))!.units).toHaveLength(0);
    expect(checkWinCondition(broken)).toBeNull();
    expect([...guide(title, view(broken)).units!].sort()).toEqual([...attackResult.advanceIds!].sort());
    expect(guide(title, view(broken)).text).toContain('B3 is clear');
    const advancer = attackResult.advanceIds![0]!;
    const from = plan.squares.find(p => getSquare(broken, p)!.units.some(u => u.id === advancer))!;
    expect(guide(title, view(broken, { selected: [advancer] })).tiles).toEqual([tile('B3')]);
    const advanced = moveUnit(broken, advancer, from, tile('B3'));
    expect(guide(title, view(advanced)).control).toBe('end');
    const next = passEnemyTurn(advanced);
    expect(next).toMatchObject({ currentPlayer: 1, phase: 'playing', actionPoints: 2 });
    expect(guide(title, view(next, { selected: [advancer] })).tiles).toEqual([tile('B4')]);
    expect(guide(title, view(next, { selected: [advancer] })).text).toBe("Now tap B4 to see where they'll go.");
    expect(guide(title, view(next, { selected: [advancer], move: tile('B4') })).text).toContain('to take the flag');
    const won = moveUnit(next, advancer, tile('B3'), tile('B4'));
    expect(checkWinCondition(won)).toBe(1);
    expect(guide(title, view({ ...won, winner: 1 })).done).toBe(true);
  });

  test('a regiment moved out of range and past Undo is sent to Restart', () => {
    const state = lesson('Big guns').setup();
    const next = passEnemyTurn(moveUnit(state, ids(state, 'B1')[0]!, tile('B1'), tile('A1')));
    expect(guide('Big guns', view(next, { target: tile('B3') }))).toMatchObject({ control: 'restart' });
  });

  test('a target that fell back is never chased on an empty tile', () => {
    const start = drillField([['artillery', 1, 2, 'B1'], ['infantry', 1, 2, 'B2'], ['infantry', 2, 3, 'B3'], ['infantry', 2, 2, 'B4']]);
    const guns = assault(start, ['B1'], 'B3');
    expect(getSquare(guns.state, tile('B3'))!.units).toHaveLength(0);
    expect(guide('First volley', view(guns.state, { attacks: [] }))).toMatchObject({ done: false, control: 'restart' });
  });

  test('every drill gives a one-line rule and a short payoff', () => {
    expect(TUTORIAL.length).toBeLessThanOrEqual(5);
    for (const l of TUTORIAL) {
      // Two lines in the coach floating over a 360px-wide phone's board.
      expect(l.tip.length).toBeLessThanOrEqual(100);
      expect(l.success.length).toBeLessThanOrEqual(70);
    }
  });

  test('when the flag guard falls back onto the flag, the final drill can still be won', () => {
    const title = 'Seize the flag';
    const start = lesson(title).setup();
    const guns = assault(start, ['B1'], 'B3');
    expect(getSquare(guns.state, tile('B4'))!.units.some(u => u.owner === 2)).toBe(true);
    // Nobody stands next to the flag yet: march the musketeers into the gap.
    const musketeers = ids(start, 'A3')[0]!;
    expect(guide(title, view(guns.state, { selected: [musketeers] })).tiles).toEqual([tile('B3')]);
    let state = passEnemyTurn(moveUnit(guns.state, musketeers, tile('A3'), tile('B3')));
    // Now drive them off the flag, then take it.
    const g = guide(title, view(state));
    expect(g.tiles).toEqual([tile('B4')]);
    expect(g.text).toContain('fell back onto its flag');
    for (let turn = 0; turn < 4 && getSquare(state, tile('B4'))!.units.some(u => u.owner === 2); turn++) {
      const from = [tile('B3'), tile('B1')].filter(p => getSquare(state, p)!.units.some(u => u.owner === 1 && !u.hasAttacked));
      state = attackSquare(state, from, tile('B4'), ids(state, 'B3', 'B1')).state;
      if (getSquare(state, tile('B4'))!.units.some(u => u.owner === 2)) state = passEnemyTurn(state);
    }
    const winner = getSquare(state, tile('B3'))!.units.find(u => u.owner === 1 && u.advance)!;
    expect(guide(title, view(state, { selected: [winner.id] })).tiles).toEqual([tile('B4')]);
    expect(checkWinCondition(moveUnit(state, winner.id, tile('B3'), tile('B4')))).toBe(1);
  });

  test('running out of orders points at End turn', () => {
    const state = { ...lesson('Seize the flag').setup(), actionPoints: 0 };
    expect(guide('Seize the flag', view(state))).toMatchObject({ control: 'end' });
  });

  test('Red never acts when the turn passes in a drill', () => {
    const start = lesson('First volley').setup();
    const next = passEnemyTurn(start);
    expect(next.grid).toEqual(start.grid);
    expect(next.turnNumber).toBe(start.turnNumber + 1);
  });
});
