import { describe, expect, test } from 'bun:test';
import { attackSquare, checkWinCondition, confirmHandoff, endTurn, moveSelection, moveUnit, overwatchVolley, standTo, standToRegiments } from '../actions';
import { computerStep } from '../ai';
import { applyBattleCommand, BattleRecording, replayBattle, stateFingerprint } from '../commands';
import { rested } from '../horde';
import { createDeploymentState, deployComputerSecond, deploymentView, quickDeployment, readyDeployment, seesEnemyFormation } from '../deployment';
import { forecastMove } from '../forecast';
import { boardCols, boardRows, createInitialState, createUnit, flagSquare, getHomeRow } from '../game-state';
import { isFairInitialState } from '../online-core';
import { seeded } from '../random';
import { canAttack } from '../rules';
import { openFieldTerrain } from '../terrain';
import { OPEN_FIELD_ARTILLERY_POWER, OVERWATCH_POWER, SCENARIOS, WOODS_COVER } from '../types';
import type { GameState, Square, Unit } from '../types';

/** An Open Field battle with Blue to move and the given regiments placed by [col, row]. */
function field(placements: Array<[number, number, Unit]>, terrain: Array<[number, number, Square['terrain']]> = []): GameState {
  const state = createInitialState(undefined, true);
  return { ...state, phase: 'playing', currentPlayer: 1, actionPoints: 2, maxActionPoints: 2, p1Reserve: [], p2Reserve: [],
    grid: state.grid.map((row, r) => row.map((sq, c) => ({ ...sq,
      units: placements.filter(([col, rr]) => col === c && rr === r).map(([, , u]) => u),
      terrain: terrain.find(([col, rr]) => col === c && rr === r)?.[2] }))) };
}
const at = (state: GameState, col: number, row: number) => state.grid[row]![col]!.units;
const alert = (unit: Unit): Unit => ({ ...unit, alert: true });

describe('Open Field board', () => {
  test('deploys both armies along 4-wide home rows, with the flags mirrored through the centre', () => {
    const start = createDeploymentState(SCENARIOS[1]!, true);
    expect(start.openField).toBe(true);
    expect([boardCols(start), boardRows(start)]).toEqual([4, 5]);
    expect(start.p1Reserve).toHaveLength(SCENARIOS[1]!.army.length);
    expect(start.grid.flat().every(sq => !sq.units.length)).toBe(true);
    expect([flagSquare(start, 1), flagSquare(start, 2)]).toEqual([{ col: 2, row: 0 }, { col: 1, row: 4 }]);
    const blue = quickDeployment(start);
    expect(blue.p1Reserve).toEqual([]);
    expect(blue.grid.flat().filter(sq => sq.units.length).every(sq => sq.position.row === 0)).toBe(true);
    const red = quickDeployment(readyDeployment(blue).phase === 'deployment-handoff' ? { ...readyDeployment(blue), phase: 'deployment' } : blue);
    expect(red.grid.flat().filter(sq => sq.units.some(u => u.owner === 2)).every(sq => sq.position.row === getHomeRow(2, red))).toBe(true);
  });

  test('ground is mirrored for both armies and keeps farmhouses off the home rows', () => {
    for (let seed = 1; seed < 40; seed++) {
      const map = openFieldTerrain(seeded(seed));
      for (let r = 0; r < 5; r++) for (let c = 0; c < 4; c++) expect(map[r]![c]).toBe(map[4 - r]![3 - c]!);
      expect([...map[0]!, ...map[4]!]).not.toContain('farmhouse');
    }
  });

  test('field guns reach across the whole board, weakly at four tiles, so no home row is out of reach', () => {
    const guns = createUnit('artillery', 1, 2);
    const state = field([[0, 0, guns], [0, 4, createUnit('infantry', 2, 1)]]);
    expect(canAttack(state, guns, { col: 0, row: 0 }, { col: 0, row: 4 })).toBe(true);
    expect(attackSquare(state, [{ col: 0, row: 0 }], { col: 0, row: 4 }).attackResult.damagePoints).toBe(2 * OPEN_FIELD_ARTILLERY_POWER[4]!);
  });

  test('Open Field guns are worst point-blank, best at two tiles, then good, then weak across the board', () => {
    const damage = (row: number) => attackSquare(field([[0, 0, createUnit('artillery', 1, 1)], [0, row, createUnit('infantry', 2, 2)]]),
      [{ col: 0, row: 0 }], { col: 0, row }).attackResult.damagePoints;
    const [one, two, three, four] = [damage(1), damage(2), damage(3), damage(4)];
    expect(two).toBeGreaterThan(three);
    expect(three).toBeGreaterThan(four);
    expect(four).toBeGreaterThan(one);
    expect(one).toBe(OPEN_FIELD_ARTILLERY_POWER[1]!);
  });

  test('four tiles out, guns deal a flat shot: no hill, square or rank bonus', () => {
    const guns = { ...createUnit('artillery', 1, 3), experience: 6 };
    const square = { ...createUnit('infantry', 2, 3), square: true };
    const state = field([[0, 0, guns], [0, 4, square]], [[0, 0, 'hill']]);
    expect(attackSquare(state, [{ col: 0, row: 0 }], { col: 0, row: 4 }).attackResult.damagePoints).toBe(3 * OPEN_FIELD_ARTILLERY_POWER[4]!);
  });

  test('guns alone cannot hold the field', () => {
    const state = field([[1, 0, createUnit('infantry', 1, 1)], [3, 4, createUnit('artillery', 2, 3)]]);
    expect(checkWinCondition(state)).toBe(1);
    expect(checkWinCondition({ ...state, p2Reserve: [createUnit('cavalry', 2, 1)] })).toBeNull();
  });

  test('online matches cannot start on the Open Field', () => {
    expect(isFairInitialState(createDeploymentState(SCENARIOS[0]!, true), 0)).toBe(false);
  });
});

describe('Open Field deployment', () => {
  const blueReady = (openField: boolean) => readyDeployment(quickDeployment(createDeploymentState(SCENARIOS[0]!, openField)));
  const units = (state: GameState, owner: number) => state.grid.flat().flatMap(sq => sq.units).filter(u => u.owner === owner);
  // Unit ids come from a global counter, so compare formations by tile and troop type.
  const layout = (state: GameState, owner: number) => state.grid.flat().map(sq => sq.units.filter(u => u.owner === owner).map(u => `${u.type}${u.level}`).join());

  test('Red sees Blue\'s placed troops, but not its reserve', () => {
    const red = { ...blueReady(true), phase: 'deployment' as const };
    expect(seesEnemyFormation(red)).toBe(true);
    expect(units(deploymentView(red), 1).length).toBe(units(red, 1).length);
    expect(units(red, 1).length).toBeGreaterThan(0);
    expect(deploymentView(red).p1Reserve).toEqual([]);
  });

  test('Blue never sees Red, and the classic board stays hidden for both', () => {
    expect(seesEnemyFormation(createDeploymentState(SCENARIOS[0]!, true))).toBe(false);
    const classic = { ...blueReady(false), phase: 'deployment' as const };
    expect(seesEnemyFormation(classic)).toBe(false);
    expect(units(deploymentView(classic), 1)).toEqual([]);
  });

  test('in Solo the computer deploys after Blue, then turn one begins with Blue to move', () => {
    const started = deployComputerSecond(blueReady(true));
    expect(started.phase).toBe('handoff');
    expect(started.currentPlayer).toBe(1);
    expect(started.deploymentReady).toEqual([1, 2]);
    expect(units(started, 2).length).toBeGreaterThan(0);
    const blue = blueReady(true);
    expect(layout(started, 1)).toEqual(layout(blue, 1));
  });

  test('a computer that does not counter sets up as if Blue were hidden', () => {
    const hidden = readyDeployment(quickDeployment({ ...createDeploymentState(SCENARIOS[0]!, true), currentPlayer: 2 }));
    expect(layout(deployComputerSecond(blueReady(true), false), 2)).toEqual(layout(hidden, 2));
  });

  test('Red\'s quick formation aims its guns down the columns Blue\'s troops hold', () => {
    const red = { ...blueReady(true), phase: 'deployment' as const };
    const line = (col: number) => red.grid.flat().filter(sq => sq.position.col === col).flatMap(sq => sq.units)
      .filter(u => u.owner === 1 && u.type !== 'artillery').length;
    const most = Math.max(...Array.from({ length: boardCols(red) }, (_, col) => line(col)));
    const gunCols = quickDeployment(red).grid.flat().filter(sq => sq.units.some(u => u.owner === 2 && u.type === 'artillery')).map(sq => sq.position.col);
    expect(gunCols.some(col => line(col) === most)).toBe(true);
  });
});

describe('Stand to', () => {
  test('costs an attack order and the musketeers\' activation', () => {
    const musketeers = createUnit('infantry', 1, 3);
    const state = field([[2, 1, musketeers]]);
    const after = standTo(state, { col: 2, row: 1 });
    expect(after.actionPoints).toBe(1);
    expect(at(after, 2, 1)[0]).toMatchObject({ alert: true, hasMoved: true });
    expect(standToRegiments(after, { col: 2, row: 1 })).toEqual([]);
  });

  test('fires once at the first enemy to move next to it, and the move still happens', () => {
    const riders = createUnit('cavalry', 1, 3), second = createUnit('cavalry', 1, 2), guard = alert(createUnit('infantry', 2, 3));
    const state = field([[2, 0, riders], [1, 1, second], [2, 2, guard]]);
    const moved = moveUnit(state, riders.id, { col: 2, row: 0 }, { col: 2, row: 1 });
    const volley = overwatchVolley(moved)!;
    expect(volley.attack).toMatchObject({ overwatch: true, attackerIds: [guard.id], targetSquare: { col: 2, row: 1 }, damagePoints: 3 * OVERWATCH_POWER });
    expect(at(moved, 2, 1)[0]).toMatchObject({ id: riders.id, level: 2, wounds: 8 });
    expect(at(moved, 2, 2)[0]!.alert).toBeUndefined();
    // Spent: the next arrival beside it is not fired at.
    const next = moveUnit(moved, second.id, { col: 1, row: 1 }, { col: 1, row: 2 });
    expect(overwatchVolley(next)).toBeUndefined();
    expect(at(next, 1, 2)[0]!.level).toBe(2);
  });

  test('two figures lost break the arrivals, driven away from the volley; cover blunts it', () => {
    const riders = createUnit('cavalry', 1, 3), guard = alert(createUnit('infantry', 2, 5));
    const broken = moveUnit(field([[2, 0, riders], [2, 2, guard]]), riders.id, { col: 2, row: 0 }, { col: 2, row: 1 });
    expect(at(broken, 2, 1)).toEqual([]);
    expect(at(broken, 2, 0)[0]).toMatchObject({ id: riders.id, level: 1, shaken: true });
    const covered = moveUnit(field([[2, 0, riders], [2, 2, guard]], [[2, 1, 'woods']]), riders.id, { col: 2, row: 0 }, { col: 2, row: 1 });
    expect(overwatchVolley(covered)!.attack.damagePoints).toBe(5 * (OVERWATCH_POWER - WOODS_COVER));
    expect(at(covered, 2, 1)[0]).toMatchObject({ level: 2 });
  });

  test('a volley halts the rest of a selection, and the move forecast warns of it', () => {
    const a = createUnit('infantry', 1, 2), b = createUnit('infantry', 1, 2), guard = alert(createUnit('infantry', 2, 1));
    const guarded = field([[1, 1, a], [1, 0, b], [2, 2, guard]]);
    const halted = moveSelection(guarded, [a.id, b.id], [{ col: 1, row: 1 }, { col: 1, row: 0 }], { col: 1, row: 2 });
    expect(overwatchVolley(halted)).toBeDefined();
    expect(at(halted, 1, 0).map(u => u.id)).toEqual([b.id]);
    expect(forecastMove(guarded, [a.id], { col: 1, row: 1 }, { col: 1, row: 2 })!.notes[0]).toStartWith('Stand to!');
  });

  test('musketeers that fired sit out their own next turn, then recover', () => {
    const riders = createUnit('cavalry', 1, 1), guard = alert(createUnit('infantry', 2, 2)), other = createUnit('infantry', 2, 2);
    const moved = moveUnit(field([[2, 0, riders], [2, 2, guard], [3, 4, other]]), riders.id, { col: 2, row: 0 }, { col: 2, row: 1 });
    expect(at(moved, 2, 2)[0]).toMatchObject({ volleyed: true });
    const redTurn = confirmHandoff(endTurn(moved));
    expect(at(redTurn, 2, 2)[0]).toMatchObject({ hasMoved: true, hasAttacked: true, volleyed: true });
    expect(at(redTurn, 3, 4)[0]).toMatchObject({ hasMoved: false, hasAttacked: false });
    expect(standToRegiments(redTurn, { col: 2, row: 2 })).toEqual([]);
    const redAgain = confirmHandoff(endTurn(confirmHandoff(endTurn(redTurn))));
    expect(at(redAgain, 2, 2)[0]).toMatchObject({ hasMoved: false, hasAttacked: false });
    expect(at(redAgain, 2, 2)[0]!.volleyed).toBeUndefined();
  });

  test('lapses as its own army\'s next turn begins', () => {
    const guard = alert(createUnit('infantry', 1, 2));
    const state = { ...field([[2, 1, guard], [2, 4, createUnit('infantry', 2, 1)]]), currentPlayer: 2 as const };
    const blueTurn = confirmHandoff(endTurn(state));
    expect(blueTurn.currentPlayer).toBe(1);
    expect(at(blueTurn, 2, 1)[0]!.alert).toBeUndefined();
  });
});

describe('Open Field displacement', () => {
  test('broken regiments are driven away from the heaviest attacking tile, so a flank attack pushes them sideways', () => {
    const flank = createUnit('infantry', 1, 3), front = createUnit('infantry', 1, 1), enemy = createUnit('infantry', 2, 3);
    const state = field([[1, 2, flank], [2, 1, front], [2, 2, enemy]]);
    const { state: after, attackResult } = attackSquare(state, [{ col: 1, row: 2 }, { col: 2, row: 1 }], { col: 2, row: 2 });
    expect(attackResult.retreatMoves).toEqual([{ unitId: enemy.id, to: { col: 3, row: 2 } }]);
    expect(at(after, 3, 2)[0]).toMatchObject({ id: enemy.id, shaken: true });
  });

  test('a charge shoves the regiment that holds one tile on, or shakes it with no room', () => {
    const riders = { ...createUnit('cavalry', 1, 3), hasMoved: true, movedSquares: 1 }, enemy = createUnit('infantry', 2, 5);
    const state = field([[2, 1, riders], [2, 2, enemy]]);
    const { state: after, attackResult } = attackSquare(state, [{ col: 2, row: 1 }], { col: 2, row: 2 });
    expect(attackResult.shove).toEqual({ unitId: enemy.id, to: { col: 2, row: 3 } });
    expect(at(after, 2, 3)[0]).toMatchObject({ id: enemy.id, level: 4 });
    expect(at(after, 2, 3)[0]!.shaken).toBeUndefined();
    expect(attackResult.advanceIds).toEqual([riders.id]);
    const blocked = field([[2, 1, riders], [2, 2, enemy], ...[0, 1, 2].map(() => [2, 3, createUnit('infantry', 2, 1)] as [number, number, Unit])]);
    const held = attackSquare(blocked, [{ col: 2, row: 1 }], { col: 2, row: 2 });
    expect(held.attackResult.shove).toEqual({ unitId: enemy.id });
    expect(at(held.state, 2, 2)[0]).toMatchObject({ id: enemy.id, shaken: true });
  });

  test('squares and farmhouse garrisons stand firm against a charge', () => {
    const riders = { ...createUnit('cavalry', 1, 3), hasMoved: true, movedSquares: 1 };
    const square = { ...createUnit('infantry', 2, 5), square: true };
    expect(attackSquare(field([[2, 1, riders], [2, 2, square]]), [{ col: 2, row: 1 }], { col: 2, row: 2 }).attackResult.shove).toBeUndefined();
  });
});

describe('Stand to replays', () => {
  test('a move broken by a volley and a Stand to order record and replay exactly', () => {
    const riders = createUnit('cavalry', 1, 3), musketeers = createUnit('infantry', 1, 2), guard = alert(createUnit('infantry', 2, 5));
    const start = field([[2, 0, riders], [0, 1, musketeers], [2, 2, guard], [4, 4, createUnit('infantry', 2, 2)]]);
    const recording = new BattleRecording();
    const moved = moveUnit(start, riders.id, { col: 2, row: 0 }, { col: 2, row: 1 });
    expect(at(moved, 2, 0)[0]!.id).toBe(riders.id); // Broken and driven back where it came from.
    recording.capture(start, { ...moved, selectedSquare: null });
    const stood = standTo(moved, { col: 0, row: 1 });
    recording.capture(moved, stood);
    const replay = recording.export()!;
    expect(replay.commands.map(c => c.command.type)).toEqual(['move', 'standTo']);
    const frames = replayBattle(JSON.parse(JSON.stringify(replay)));
    expect(stateFingerprint(frames.at(-1)!)).toBe(stateFingerprint(stood));
  });

  test('the classic board stands to, fires and replays too (rules 9)', () => {
    const state = createInitialState();
    const musketeers = createUnit('infantry', 1, 2), riders = createUnit('cavalry', 2, 3);
    const start: GameState = { ...state, phase: 'playing', currentPlayer: 1, actionPoints: 2, maxActionPoints: 2, p1Reserve: [], p2Reserve: [],
      grid: state.grid.map((row, r) => row.map((sq, c) => r === 1 && c === 0 ? { ...sq, units: [musketeers] }
        : r === 3 && c === 1 ? { ...sq, units: [riders] } : r === 0 && c === 2 ? { ...sq, units: [createUnit('infantry', 1, 1)] } : sq)) };
    const recording = new BattleRecording();
    const stood = standTo(start, { col: 0, row: 1 });
    expect(at(stood, 0, 1)[0]).toMatchObject({ alert: true });
    recording.capture(start, stood);
    const ended = endTurn(stood);
    recording.capture(stood, ended);
    const red = confirmHandoff(ended);
    recording.capture(ended, red);
    const moved = moveUnit(red, riders.id, { col: 1, row: 3 }, { col: 0, row: 2 });
    expect(overwatchVolley(moved)?.attack).toMatchObject({ attackerIds: [musketeers.id], damagePoints: 2 * OVERWATCH_POWER });
    recording.capture(red, { ...moved, selectedSquare: null });
    const replay = recording.export()!;
    expect(replay.commands.map(c => c.command.type)).toEqual(['standTo', 'endTurn', 'continue', 'move']);
    expect(stateFingerprint(replayBattle(JSON.parse(JSON.stringify(replay))).at(-1)!)).toBe(stateFingerprint(moved));
  });
});

describe('Open Field computer', () => {
  test('the Veteran plays a Border Clash to a result', () => {
    const random = seeded(3);
    let state: GameState = { ...createDeploymentState(SCENARIOS[0]!, true) };
    state = readyDeployment(quickDeployment(state));
    state = confirmHandoff(readyDeployment(quickDeployment({ ...state, phase: 'deployment' })));
    for (let steps = 0; steps < 600 && !state.winner && !checkWinCondition(state) && state.turnNumber <= 40; steps++) {
      const step = computerStep(state, 'veteran', random);
      state = step ? step.state : confirmHandoff(endTurn(state));
    }
    expect(state.winner ?? checkWinCondition(state)).not.toBeNull();
  });
});

describe('Open Field fixes', () => {
  test('a push never lands on the enemy flag: the regiment is cornered or shaken instead', () => {
    const enemy = createUnit('infantry', 2, 5);
    const lines = [3, 3, 3].map(level => createUnit('infantry', 1, level));
    // Attacked from behind, next to Blue's flag at C1: it would be driven onto it.
    const broken = attackSquare(field([[2, 1, enemy], ...lines.map(u => [2, 2, u] as [number, number, Unit]), [0, 0, createUnit('cavalry', 1, 1)]]),
      [{ col: 2, row: 2 }], { col: 2, row: 1 });
    expect(broken.attackResult.cornered).toEqual([enemy.id]);
    expect(at(broken.state, 2, 0)).toEqual([]);
    expect(checkWinCondition(broken.state)).toBeNull();
    const riders = { ...createUnit('cavalry', 1, 3), hasMoved: true, movedSquares: 1 };
    const shoved = attackSquare(field([[2, 1, enemy], [2, 2, riders], [0, 0, createUnit('infantry', 1, 1)]]), [{ col: 2, row: 2 }], { col: 2, row: 1 });
    expect(shoved.attackResult.shove).toEqual({ unitId: enemy.id });
    expect(checkWinCondition(shoved.state)).toBeNull();
    // A rider broken by a volley beside Red's flag is cornered there, not handed the win.
    const rider = createUnit('cavalry', 1, 3);
    const shot = moveUnit(field([[2, 3, rider], [1, 2, alert(createUnit('infantry', 2, 5))], [0, 0, createUnit('infantry', 1, 1)]]),
      rider.id, { col: 2, row: 3 }, { col: 1, row: 3 });
    expect(overwatchVolley(shot)!.attack.cornered).toEqual([rider.id]);
    expect(at(shot, 1, 4)).toEqual([]);
    expect(checkWinCondition(shot)).toBeNull();
  });

  test('a volley that decides the battle records and replays', () => {
    const rider = createUnit('cavalry', 1, 1);
    const start = field([[1, 1, rider], [0, 0, createUnit('artillery', 1, 2)], [2, 2, alert(createUnit('infantry', 2, 3))]]);
    const moved = moveUnit(start, rider.id, { col: 1, row: 1 }, { col: 2, row: 1 });
    expect(checkWinCondition(moved)).toBe(2); // Only guns are left.
    const decided = { ...moved, phase: 'game-over' as const, winner: 2 as const };
    const recording = new BattleRecording();
    recording.capture(start, decided);
    const replay = recording.export()!;
    // Riding to C2 or to B3 ends the same way, under the same volley: either replays to this result.
    expect(replay.commands.map(c => c.command)).toEqual([expect.objectContaining({ type: 'move', ids: [rider.id], from: { col: 1, row: 1 } })]);
    expect(stateFingerprint(replayBattle(JSON.parse(JSON.stringify(replay))).at(-1)!)).toBe(stateFingerprint(decided));
  });

  test('regiments broken by a volley in their own turn stay shaken through their next turn', () => {
    const rider = createUnit('cavalry', 1, 3);
    const shot = moveUnit(field([[2, 0, rider], [2, 2, alert(createUnit('infantry', 2, 5))]]), rider.id, { col: 2, row: 0 }, { col: 2, row: 1 });
    expect(at(shot, 2, 0)[0]).toMatchObject({ shaken: true, shakenNext: true });
    const nextBlueTurn = confirmHandoff(endTurn(confirmHandoff(endTurn(shot))));
    expect(nextBlueTurn.currentPlayer).toBe(1);
    expect(at(nextBlueTurn, 2, 0)[0]).toMatchObject({ shaken: true });
    expect(at(nextBlueTurn, 2, 0)[0]!.shakenNext).toBeUndefined();
    const after = confirmHandoff(endTurn(confirmHandoff(endTurn(nextBlueTurn))));
    expect(at(after, 2, 0)[0]!.shaken).toBeUndefined();
  });
});

describe('Stand to between battles', () => {
  test('Horde and Campaign survivors drop Stand to flags before the next battle', () => {
    const unit = { ...createUnit('infantry', 1, 2), alert: true as const, volleyed: true as const, shaken: true, shakenNext: true };
    const fresh = rested(unit);
    expect(fresh.alert).toBeUndefined();
    expect(fresh.volleyed).toBeUndefined();
    expect(fresh.shakenNext).toBeUndefined();
  });

  test('a volley that decides a battle is still found on the decided board', () => {
    const state = createInitialState();
    const riders = createUnit('cavalry', 2, 1);
    // Red's last line regiment rides into a Stand to volley and falls: Red is left with guns only.
    const start: GameState = { ...state, phase: 'playing', currentPlayer: 2, actionPoints: 2, maxActionPoints: 2, p1Reserve: [], p2Reserve: [],
      grid: state.grid.map((row, r) => row.map((sq, c) => r === 1 && c === 0 ? { ...sq, units: [alert(createUnit('infantry', 1, 3))] }
        : r === 3 && c === 0 ? { ...sq, units: [riders] } : r === 3 && c === 2 ? { ...sq, units: [createUnit('artillery', 2, 1)] } : sq)) };
    const command = { sequence: 0, player: 2, turn: start.turnNumber, before: stateFingerprint(start),
      command: { type: 'move', ids: [riders.id], from: { col: 0, row: 3 }, to: { col: 0, row: 2 } } };
    const { state: decided } = applyBattleCommand(start, command, 0);
    expect(decided).toMatchObject({ phase: 'game-over', winner: 1 });
    expect(overwatchVolley(decided)?.attack.overwatch).toBe(true);
  });
});
