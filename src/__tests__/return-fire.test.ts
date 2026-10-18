import { describe, expect, test } from 'bun:test';
import { attackSquare } from '../actions';
import { animatedTroops, battlePhase, returnFireShooters, BATTLE_DURATION, IMPACT_TIME, RETURN_IMPACT } from '../battle-animation';
import { battleSoundEvents } from '../sound';
import { stateFingerprint } from '../commands';
import { forecastAttack, losingTrade } from '../forecast';
import { assaultFeedback } from '../feedback';
import { createInitialState, createUnit } from '../game-state';
import { RETURN_FIRE_POWER, WOODS_COVER } from '../types';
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

  test('only the front regiment fires back: a full tile in woods hits no harder than its front', () => {
    const attacker = createUnit('infantry', 1, 3), front = createUnit('infantry', 2, 2);
    const before = field([[1, 1, attacker], [1, 2, front], [1, 2, createUnit('infantry', 2, 3)], [1, 2, createUnit('cavalry', 2, 3)]], [[1, 2, 'woods']]);
    const { state: after, attackResult } = attackSquare(before, [{ col: 1, row: 1 }], { col: 1, row: 2 });
    // 3 × (16 − 6) = 30 to the front regiment; it alone fires back, 2 × 12, not 8 × 12 from the whole tile.
    expect(attackResult.unitDamage).toEqual([expect.objectContaining({ unitId: front.id, healthDamage: 30 })]);
    expect(attackResult.returnFire).toEqual([expect.objectContaining({ unitId: attacker.id, healthDamage: 2 * RETURN_FIRE_POWER })]);
    const animation = { before, after, attack: attackResult, startedAt: 0, duration: BATTLE_DURATION };
    expect(returnFireShooters(animation).map(u => u.id)).toEqual([front.id]);
  });

  test('when the front regiment falls, the next one takes its place and fires back', () => {
    const attacker = createUnit('infantry', 1, 3), front = createUnit('infantry', 2, 1), next = createUnit('infantry', 2, 2);
    // 48 damage: 40 destroys the front, 8 wounds the next regiment, which holds and fires 2 × 12.
    const { attackResult } = attackSquare(field([[1, 1, attacker], [1, 2, front], [1, 2, next]]), [{ col: 1, row: 1 }], { col: 1, row: 2 });
    expect(attackResult.unitDamage).toEqual([expect.objectContaining({ unitId: front.id, destroyed: true }), expect.objectContaining({ unitId: next.id, healthDamage: 8 })]);
    expect(attackResult.returnFire).toEqual([expect.objectContaining({ unitId: attacker.id, healthDamage: 2 * RETURN_FIRE_POWER })]);
  });
});

describe('clearing a tile', () => {
  test('earns no extra attack order', () => {
    const a = createUnit('infantry', 1, 3), b = createUnit('infantry', 1, 3);
    const state = field([[0, 1, a], [1, 1, b], [0, 2, createUnit('infantry', 2, 1)], [1, 2, createUnit('infantry', 2, 1)], [1, 3, createUnit('infantry', 2, 1)]]);
    const first = attackSquare(state, [{ col: 0, row: 1 }], { col: 0, row: 2 });
    expect(first.state.grid[2]![0]!.units).toEqual([]);
    expect(first.state.actionPoints).toBe(1);
    expect(attackSquare(first.state, [{ col: 1, row: 1 }], { col: 1, row: 2 }).state.actionPoints).toBe(0);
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

describe('losing trades', () => {
  test('an assault that takes more health back than it deals is flagged and explained', () => {
    const attacker = createUnit('infantry', 1, 2), enemy = createUnit('infantry', 2, 3);
    // Into woods: 2 × (16 − 6) = 20 dealt, 3 × 12 = 36 back.
    const woods = field([[1, 1, attacker], [1, 2, enemy]], [[1, 2, 'woods']]);
    const forecast = forecastAttack(woods, [{ col: 1, row: 1 }], { col: 1, row: 2 });
    expect([forecast.healthDamage, forecast.returnDamage]).toEqual([20, 36]);
    expect(losingTrade(forecast)).toBe(true);
    expect(assaultFeedback(woods, [{ col: 1, row: 1 }], { col: 1, row: 2 }, [attacker.id]).reasons[0]).toStartWith('You lose more than you deal');
    // In the open against two figures: 32 dealt, 24 back, no warning.
    const open = field([[1, 1, attacker], [1, 2, createUnit('infantry', 2, 2)]]);
    expect(losingTrade(forecastAttack(open, [{ col: 1, row: 1 }], { col: 1, row: 2 }))).toBe(false);
    expect(assaultFeedback(open, [{ col: 1, row: 1 }], { col: 1, row: 2 }, [attacker.id]).reasons.join(' ')).not.toContain('You lose more');
  });
});
