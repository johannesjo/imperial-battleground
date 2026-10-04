import { describe, expect, test } from 'bun:test';
import { attackSquare, checkWinCondition, confirmHandoff, moveUnit, planRides } from '../actions';
import { placeDeployment, readyDeployment } from '../deployment';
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
    const state = lesson('Your command').setup();
    expect(coachGuidance(lesson('Your command'), view(state), true)).toMatchObject({ done: true, text: lesson('Your command').success });
  });

  test('the first drill completes when the musketeers are selected', () => {
    const state = lesson('Your command').setup();
    expect(guide('Your command', view(state)).units).toEqual(ids(state, 'B1').slice(0, 1));
    expect(guide('Your command', view(state, { selected: ids(state, 'B1').slice(0, 1) })).done).toBe(true);
  });

  test('the march drill walks through select, preview and confirm', () => {
    const state = lesson('March').setup();
    const id = ids(state, 'B1')[0]!;
    expect(guide('March', view(state)).units).toEqual([id]);
    expect(guide('March', view(state, { selected: [id] })).tiles).toEqual([tile('B2')]);
    expect(guide('March', view(state, { selected: [id], move: tile('B2') })).control).toBe('move');
    expect(guide('March', view(moveUnit(state, id, tile('B1'), tile('B2')))).done).toBe(true);
    expect(guide('March', view(moveUnit(state, id, tile('B1'), tile('A1')))).control).toBe('undo');
  });

  test('the musket drill walks through target, attackers and launch', () => {
    const state = lesson('Musketeers fire').setup();
    const id = ids(state, 'B2')[0]!;
    expect(guide('Musketeers fire', view(state)).tiles).toEqual([tile('B3')]);
    expect(guide('Musketeers fire', view(state, { target: tile('B3') })).units).toEqual([id]);
    expect(guide('Musketeers fire', view(state, { target: tile('B3'), selected: [id] })).control).toBe('launch');
    const { state: after, attackResult } = assault(state, ['B2'], 'B3');
    expect(attackResult.damagePoints).toBe(48);
    expect(guide('Musketeers fire', view(after, { attacks: [attackResult] })).done).toBe(true);
    expect(checkWinCondition(after)).toBeNull();
  });

  test('the musket drill offers undo when the musketeers march away', () => {
    const state = lesson('Musketeers fire').setup();
    const moved = moveUnit(state, ids(state, 'B2')[0]!, tile('B2'), tile('A2'));
    expect(guide('Musketeers fire', view(moved))).toMatchObject({ control: 'undo' });
  });

  test('the cavalry drill completes with a ride and charge, and catches a two-tile ride', () => {
    const start = lesson('Cavalry charge').setup();
    const plan = planRides(start, [{ ids: ids(start, 'A1'), from: tile('A1') }], tile('A3'))!;
    const { attackResult } = attackSquare(plan.moved, plan.squares, tile('A3'), plan.ids);
    expect(attackResult.bonuses).toContain('cavalry-charge');
    expect(guide('Cavalry charge', view(plan.moved, { attacks: [attackResult] })).done).toBe(true);
    const galloped = moveUnit(start, ids(start, 'A1')[0]!, tile('A1'), tile('C1'));
    expect(guide('Cavalry charge', view(galloped))).toMatchObject({ control: 'undo' });
  });

  test('the gun drill bombards at range two and the target falls back', () => {
    const { state, attackResult } = assault(lesson('Field guns').setup(), ['B1'], 'B3');
    expect(attackResult.damagePoints).toBe(40);
    expect(attackResult.retreats?.length).toBe(1);
    expect(guide('Field guns', view(state, { attacks: [attackResult] })).done).toBe(true);
    const wrongRange: AttackResult = { ...attackResult, targetSquare: tile('B4') };
    expect(guide('Field guns', view(state, { attacks: [wrongRange] })).done).toBe(false);
  });

  test('the flanking drill asks for every missing attacker and recovers from a lone attack', () => {
    const start = lesson('Flanking').setup();
    const partial = guide('Flanking', view(start, { target: tile('B3'), selected: ids(start, 'B2') }));
    expect(partial.units).toEqual(ids(start, 'A3', 'C3'));
    expect(partial.text).toContain('A3 and C3');
    const single = assault(start, ['B2'], 'B3');
    expect(guide('Flanking', view(single.state, { attacks: [single.attackResult] }))).toMatchObject({ done: false, control: 'end' });
    const { state, attackResult } = assault(start, ['A3', 'B2', 'C3'], 'B3');
    expect(attackResult.bonuses).toContain('flanking-3');
    expect(guide('Flanking', view(state, { attacks: [attackResult] })).done).toBe(true);
    expect(checkWinCondition(state)).toBeNull();
  });

  test('the combined arms drill needs two troop types', () => {
    const start = lesson('Combined arms').setup();
    const { state, attackResult } = assault(start, ['B2'], 'B3');
    expect(attackResult.bonuses).toContain('combined-arms-2');
    expect(guide('Combined arms', view(state, { attacks: [attackResult] })).done).toBe(true);
    const guns = attackSquare(start, [tile('B1')], tile('B3'), ids(start, 'B1'));
    expect(guide('Combined arms', view(guns.state, { attacks: [guns.attackResult] })).done).toBe(false);
  });

  test('the deployment drill places the reserve, then readies for battle', () => {
    let state = lesson('Deploy').setup();
    expect(state).toMatchObject({ phase: 'deployment', deploymentReady: [2] });
    expect(guide('Deploy', view(state)).reserve).toBe(true);
    const [first] = state.p1Reserve;
    expect(guide('Deploy', view(state, { selected: [first!.id] })).tiles).toHaveLength(3);
    for (const [i, unit] of state.p1Reserve.entries()) state = placeDeployment(state, unit.id, { col: i, row: 0 });
    expect(guide('Deploy', view(state)).control).toBe('end');
    const ready = readyDeployment(state);
    expect(ready.phase).toBe('handoff');
    const playing = confirmHandoff(ready);
    expect(playing).toMatchObject({ phase: 'playing', currentPlayer: 1 });
    expect(guide('Deploy', view(playing)).done).toBe(true);
  });

  test('the final drill guides the break, the advance, the turn and the capture', () => {
    const title = 'Take the flag';
    const start = lesson(title).setup();
    expect(guide(title, view(start)).tiles).toEqual([tile('B3')]);
    const plan = planRides(start, [{ ids: ids(start, 'C2'), from: tile('C2') }], tile('B3'),
      { squares: [tile('B1'), tile('A3')], ids: ids(start, 'B1', 'A3') })!;
    const { state: broken, attackResult } = attackSquare(plan.moved, plan.squares, tile('B3'), plan.ids);
    expect(getSquare(broken, tile('B3'))!.units).toHaveLength(0);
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
    const won = moveUnit(next, advancer, tile('B3'), tile('B4'));
    expect(checkWinCondition(won)).toBe(1);
    expect(guide(title, view({ ...won, winner: 1 })).done).toBe(true);
  });

  test('a march that strays and then ends the turn is guided forward from where it stands', () => {
    const state = lesson('March').setup();
    const id = ids(state, 'B1')[0]!;
    const next = passEnemyTurn(moveUnit(state, id, tile('B1'), tile('A1')));
    expect(guide('March', view(next, { selected: [id] })).tiles).toEqual([tile('A2')]);
  });

  test('a regiment moved out of range and past Undo is sent to Restart', () => {
    const state = lesson('Field guns').setup();
    const next = passEnemyTurn(moveUnit(state, ids(state, 'B1')[0]!, tile('B1'), tile('A1')));
    expect(guide('Field guns', view(next, { target: tile('B3') }))).toMatchObject({ control: 'restart' });
  });

  test('a target that fell back is never chased on an empty tile', () => {
    const start = lesson('Combined arms').setup();
    const guns = assault(start, ['B1'], 'B3');
    expect(getSquare(guns.state, tile('B3'))!.units).toHaveLength(0);
    expect(guide('Combined arms', view(guns.state, { attacks: [guns.attackResult] }))).toMatchObject({ done: false, control: 'restart' });
  });

  test('the flanking drill holds the launch until all three tiles join, and a two-tile flank does not count', () => {
    const start = lesson('Flanking').setup();
    expect(guide('Flanking', view(start, { target: tile('B3'), selected: ids(start, 'A3', 'B2') })).hold).toContain('C3');
    expect(guide('Flanking', view(start, { target: tile('B3'), selected: ids(start, 'A3', 'B2', 'C3') })).hold).toBeUndefined();
    const { state, attackResult } = assault(start, ['A3', 'B2'], 'B3');
    expect(attackResult.bonuses).toContain('flanking-2');
    expect(guide('Flanking', view(state, { attacks: [attackResult] })).done).toBe(false);
  });

  test('the deployment drill holds Ready, and does not count, until the reserve is empty', () => {
    let state = lesson('Deploy').setup();
    const [first] = state.p1Reserve;
    state = placeDeployment(state, first!.id, tile('B1'));
    expect(guide('Deploy', view(state)).hold).toContain('all three');
    const early = confirmHandoff(readyDeployment(state));
    expect(early.phase).toBe('playing');
    expect(guide('Deploy', view(early)).done).toBe(false);
  });

  test('when the flag guard falls back onto the flag, the final drill can still be won', () => {
    const title = 'Take the flag';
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
    const state = { ...lesson('Flanking').setup(), actionPoints: 0 };
    expect(guide('Flanking', view(state))).toMatchObject({ control: 'end' });
  });

  test('Red never acts when the turn passes in a drill', () => {
    const start = lesson('Musketeers fire').setup();
    const next = passEnemyTurn(start);
    expect(next.grid).toEqual(start.grid);
    expect(next.turnNumber).toBe(start.turnNumber + 1);
  });
});
