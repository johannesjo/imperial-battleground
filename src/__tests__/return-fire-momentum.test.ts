import { describe, expect, test } from 'bun:test';
import { attackSquare, confirmHandoff, endTurn } from '../actions';
import { animatedTroops, battlePhase, returnFireShooters, BATTLE_DURATION, IMPACT_TIME, RETURN_IMPACT } from '../battle-animation';
import { battleSoundEvents } from '../sound';
import { BattleRecording, replayBattle, stateFingerprint } from '../commands';
import { forecastAttack } from '../forecast';
import { createInitialState, createUnit } from '../game-state';
import { MOMENTUM_ORDERS, RETURN_FIRE_POWER, WOODS_COVER } from '../types';
import type { GameState, GridRow, Square, Unit } from '../types';

function field(placements: Array<[number, number, Unit]>, terrain: Array<[number, number, Square['terrain']]> = []): GameState {
  const state = createInitialState();
  return { ...state, phase: 'playing', currentPlayer: 1, actionPoints: 2, maxActionPoints: 2, p1Reserve: [], p2Reserve: [],
    grid: state.grid.map((row, r) => row.map((sq, c) => ({ ...sq,
      units: placements.filter(([col, rr]) => col === c && rr === r).map(([, , u]) => u),
      terrain: terrain.find(([col, rr]) => col === c && rr === r)?.[2] })) as unknown as GridRow) };
}
const unitAt = (state: GameState, col: number, row: number, id: string) => state.grid[row]![col]!.units.find(u => u.id === id);

describe('return fire', () => {
  test('defenders that hold fire back at the adjacent attacking tile with the most figures', () => {
    const front = createUnit('infantry', 1, 3), flank = createUnit('infantry', 1, 1), enemy = createUnit('infantry', 2, 5);
    // 4 figures at 26 (flanking): 104 damage, so the 5-figure regiment loses two and would fall back,
    // but a full rear holds it in place: cornered and shaken, it does not fire back.
    const cornered = field([[1, 1, front], [0, 2, flank], [1, 2, enemy], [1, 3, createUnit('infantry', 2, 1)],
      [1, 3, createUnit('infantry', 2, 1)], [1, 3, createUnit('infantry', 2, 1)]]);
    expect(attackSquare(cornered, [{ col: 1, row: 1 }, { col: 0, row: 2 }], { col: 1, row: 2 }).attackResult.returnFire).toBeUndefined();
    // From one tile only: 3 × 16 = 48, one figure lost; four figures hold and fire back 4 × 12 = 48.
    const state = field([[1, 1, front], [0, 2, flank], [1, 2, enemy]]);
    const { state: after, attackResult } = attackSquare(state, [{ col: 1, row: 1 }], { col: 1, row: 2 });
    expect(attackResult.returnFireSquare).toEqual({ col: 1, row: 1 });
    expect(attackResult.returnFire).toEqual([expect.objectContaining({ unitId: front.id, healthDamage: 4 * RETURN_FIRE_POWER, damage: 1 })]);
    expect(unitAt(after, 1, 1, front.id)).toMatchObject({ level: 2, wounds: 8 });
    expect(unitAt(after, 0, 2, flank.id)).toEqual(flank);
    expect(after.actionPoints).toBe(1);
  });

  test('on a tie the first tile in grid order takes the fire, whatever order the regiments were picked in', () => {
    const left = createUnit('infantry', 1, 2), right = createUnit('infantry', 1, 2), enemy = createUnit('infantry', 2, 3);
    // A farmhouse garrison holds, so it always fires back.
    const state = field([[0, 2, left], [2, 2, right], [1, 2, enemy]], [[1, 2, 'farmhouse']]);
    const a = attackSquare(state, [{ col: 2, row: 2 }, { col: 0, row: 2 }], { col: 1, row: 2 });
    const b = attackSquare(state, [{ col: 0, row: 2 }, { col: 2, row: 2 }], { col: 1, row: 2 });
    expect(a.attackResult.returnFireSquare).toEqual({ col: 0, row: 2 });
    expect(stateFingerprint(a.state)).toBe(stateFingerprint(b.state));
  });

  test('cover on the attacking tile blunts return fire, and the forecast shows it', () => {
    const attacker = createUnit('infantry', 1, 1), enemy = createUnit('infantry', 2, 3);
    const state = field([[0, 1, attacker], [0, 2, enemy]], [[0, 1, 'woods']]);
    const forecast = forecastAttack(state, [{ col: 0, row: 1 }], { col: 0, row: 2 });
    expect(forecast.returnDamage).toBe(3 * (RETURN_FIRE_POWER - WOODS_COVER));
    expect(forecast.returnFire).toEqual(attackSquare(state, [{ col: 0, row: 1 }], { col: 0, row: 2 }).attackResult.returnFire!);
  });

  test('guns firing from range two are out of reach', () => {
    const guns = createUnit('artillery', 1, 1), enemy = createUnit('infantry', 2, 3);
    const result = attackSquare(field([[1, 0, guns], [1, 2, enemy]]), [{ col: 1, row: 0 }], { col: 1, row: 2 }).attackResult;
    expect(result.unitDamage[0]!.healthDamage).toBe(20);
    expect(result.returnFire).toBeUndefined();
  });

  test('shaken defenders cannot fire back, and return fire can destroy the attackers', () => {
    const attacker = createUnit('infantry', 1, 1), enemy = createUnit('infantry', 2, 5);
    const steady = attackSquare(field([[1, 1, attacker], [1, 2, enemy]]), [{ col: 1, row: 1 }], { col: 1, row: 2 });
    expect(steady.attackResult.returnFire).toEqual([expect.objectContaining({ unitId: attacker.id, destroyed: true })]);
    expect(steady.state.grid[1]![1]!.units).toEqual([]);
    const shaken = attackSquare(field([[1, 1, attacker], [1, 2, { ...enemy, shaken: true }]]), [{ col: 1, row: 1 }], { col: 1, row: 2 });
    expect(shaken.attackResult.returnFire).toBeUndefined();
  });

  test('defending guns never fire back; line troops beside them still do', () => {
    const attacker = createUnit('infantry', 1, 1), guns = createUnit('artillery', 2, 5), line = createUnit('infantry', 2, 1);
    const alone = attackSquare(field([[1, 1, attacker], [1, 2, guns]]), [{ col: 1, row: 1 }], { col: 1, row: 2 });
    expect(alone.attackResult.returnFire).toBeUndefined();
    expect(unitAt(alone.state, 1, 1, attacker.id)).toBeDefined();
    const mixed = attackSquare(field([[1, 1, attacker], [1, 2, guns], [1, 2, line]]), [{ col: 1, row: 1 }], { col: 1, row: 2 });
    expect(mixed.attackResult.returnFire?.[0]?.healthDamage).toBe(RETURN_FIRE_POWER);
  });
});

describe('momentum', () => {
  test('the first tile cleared each turn earns an attack order, and the next turn starts afresh', () => {
    const a = createUnit('infantry', 1, 3), b = createUnit('infantry', 1, 3), c = createUnit('infantry', 1, 3);
    const state = field([[0, 1, a], [1, 1, b], [2, 1, c], [0, 2, createUnit('infantry', 2, 1)], [1, 2, createUnit('infantry', 2, 1)],
      [2, 2, createUnit('infantry', 2, 1)], [1, 3, createUnit('infantry', 2, 1)]]);
    const first = attackSquare(state, [{ col: 0, row: 1 }], { col: 0, row: 2 });
    expect(first.attackResult.momentum).toBe(true);
    expect(first.state).toMatchObject({ actionPoints: 2 - 1 + MOMENTUM_ORDERS, momentum: true });
    const second = attackSquare(first.state, [{ col: 1, row: 1 }], { col: 1, row: 2 });
    expect(second.attackResult.momentum).toBeUndefined();
    expect(second.state.actionPoints).toBe(1);
    const next = confirmHandoff(endTurn(second.state));
    expect(next.momentum).toBeUndefined();
  });

  test('a turn with momentum records and replays', () => {
    const a = createUnit('infantry', 1, 3), b = createUnit('infantry', 1, 3), c = createUnit('infantry', 1, 3);
    let state = field([[0, 1, a], [1, 1, b], [2, 1, c], [0, 2, createUnit('infantry', 2, 1)], [1, 2, createUnit('infantry', 2, 1)],
      [2, 2, createUnit('infantry', 2, 1)], [1, 3, createUnit('infantry', 2, 1)]]);
    const recording = new BattleRecording();
    for (const col of [0, 1, 2]) {
      const result = attackSquare(state, [{ col, row: 1 }], { col, row: 2 });
      recording.capture(state, result.state, result.attackResult);
      state = result.state;
    }
    // Three attacks on two orders: the momentum order paid for the third.
    expect(state.actionPoints).toBe(0);
    const replay = recording.export();
    expect(replay).not.toBeNull();
    expect(replayBattle(replay).at(-1)!.actionPoints).toBe(0);
  });
});

describe('return fire animation', () => {
  test('defenders turn and fire back, and the attackers fall only when that volley lands', () => {
    const front = createUnit('infantry', 1, 3), enemy = createUnit('infantry', 2, 5);
    const before = field([[1, 1, front], [1, 2, enemy]]);
    const { state: after, attackResult } = attackSquare(before, [{ col: 1, row: 1 }], { col: 1, row: 2 });
    expect(attackResult.returnFire).toEqual([expect.objectContaining({ unitId: front.id, damage: 1 })]);
    const animation = { before, after, attack: attackResult, startedAt: 0, duration: BATTLE_DURATION };
    expect(returnFireShooters(animation).map(u => u.id)).toEqual([enemy.id]);
    const at = (t: number, id: string) => animatedTroops(animation, t, false).find(p => p.unit.id === id)!;
    expect(at(IMPACT_TIME + 0.01, front.id).unit.level).toBe(3);
    expect(at(RETURN_IMPACT - 0.001, front.id).unit.level).toBe(3);
    expect(at(RETURN_IMPACT, front.id)).toMatchObject({ unit: { level: 2 }, casualties: { count: 1, progress: 0 } });
    // Blue is below red on the board: red turns south to face it and fires in the return motion.
    expect(at(RETURN_IMPACT, enemy.id)).toMatchObject({ facing: 'south', motion: { kind: 'return' } });
    expect(battlePhase(animation, RETURN_IMPACT)).toBe('Return fire');
    const shots = battleSoundEvents(animation, false).filter(e => e.kind === 'musket' && e.at > IMPACT_TIME * BATTLE_DURATION / 1000);
    expect(shots).toHaveLength(after.grid[2]![1]!.units[0]!.level);
  });

  test('a regiment destroyed by return fire fades out after the volley, not at the first impact', () => {
    const attacker = createUnit('infantry', 1, 1), enemy = createUnit('infantry', 2, 5);
    const before = field([[1, 1, attacker], [1, 2, enemy]]);
    const { state: after, attackResult } = attackSquare(before, [{ col: 1, row: 1 }], { col: 1, row: 2 });
    const animation = { before, after, attack: attackResult, startedAt: 0, duration: BATTLE_DURATION };
    expect(animatedTroops(animation, RETURN_IMPACT - 0.001, false).find(p => p.unit.id === attacker.id)).toMatchObject({ opacity: 1, unit: { level: 1 } });
    expect(animatedTroops(animation, 1, false).find(p => p.unit.id === attacker.id)).toBeUndefined();
  });

  test('defending guns stay silent', () => {
    const attacker = createUnit('infantry', 1, 1), guns = createUnit('artillery', 2, 3);
    const before = field([[1, 1, attacker], [1, 2, guns]]);
    const { state: after, attackResult } = attackSquare(before, [{ col: 1, row: 1 }], { col: 1, row: 2 });
    const animation = { before, after, attack: attackResult, startedAt: 0, duration: BATTLE_DURATION };
    expect(returnFireShooters(animation)).toEqual([]);
    expect(animatedTroops(animation, RETURN_IMPACT, false).find(p => p.unit.id === guns.id)?.motion).toBeUndefined();
  });
});
