import { describe, expect, test } from 'bun:test';
import { attackSquare, previewAttack, endTurn, confirmHandoff, checkWinCondition, moveUnit } from '../actions';
import { createBattleState, createInitialState, createUnit } from '../game-state';
import { forecastAttack } from '../forecast';
import { computerStep } from '../ai';
import { getValidMoves } from '../rules';
import { SCENARIOS } from '../types';
import type { GameState, GridRow, Square, Unit } from '../types';

function field(placements: Array<[number, number, Unit]>, terrain: Array<[number, number, Square['terrain']]> = []) {
  const state = createInitialState();
  return { ...state, phase: 'playing' as const, grid: state.grid.map((row, r) => row.map((sq, c) => ({ ...sq,
    units: placements.filter(([col, rr]) => col === c && rr === r).map(([, , u]) => u),
    terrain: terrain.find(([col, rr]) => col === c && rr === r)?.[2],
  })) as unknown as GridRow) };
}

describe('terrain and exact forecasts', () => {
  test('scenario terrain is symmetric under a half turn', () => {
    for (const scenario of SCENARIOS) {
      const state = createBattleState(scenario);
      for (const sq of state.grid.flat()) expect(sq.terrain).toBe(state.grid[3 - sq.position.row]![2 - sq.position.col]!.terrain);
    }
  });
  test('hill artillery and woods cover combine in both forecast and actual attacks', () => {
    const units: Array<[number, number, Unit]> = [[0, 0, createUnit('artillery', 1, 2)], [0, 2, createUnit('infantry', 2, 5)]];
    const hill = field(units, [[0, 0, 'hill']]);
    const woods = field(units, [[0, 0, 'hill'], [0, 2, 'woods']]);
    expect(previewAttack(hill, [{ col: 0, row: 0 }], { col: 0, row: 2 }).pools[0]!.power).toBe(28);
    expect(previewAttack(woods, [{ col: 0, row: 0 }], { col: 0, row: 2 }).pools[0]!.power).toBe(22);
    expect(attackSquare(hill, [{ col: 0, row: 0 }], { col: 0, row: 2 }).attackResult.damagePoints).toBe(56);
    expect(attackSquare(woods, [{ col: 0, row: 0 }], { col: 0, row: 2 }).attackResult.damagePoints).toBe(44);
  });
  test('woods reduce musketeer damage while hills do not boost musketeers', () => {
    const state = field([[0, 1, createUnit('infantry', 1, 3)], [0, 2, createUnit('infantry', 2, 3)]], [[0, 1, 'hill'], [0, 2, 'woods']]);
    expect(previewAttack(state, [{ col: 0, row: 1 }], { col: 0, row: 2 }).power).toBe(10);
  });
  test('forecasts exactly match resolution including wounds and blocked retreats', () => {
    const defender = { ...createUnit('infantry', 2, 3), wounds: 8 };
    for (const blocked of [false, true]) {
      const units: Array<[number, number, Unit]> = [[0, 1, createUnit('infantry', 1, 5)], [0, 2, defender]];
      if (blocked) units.push([0, 3, createUnit('infantry', 1, 1)]);
      const state = field(units);
      const forecast = forecastAttack(state, [{ col: 0, row: 1 }], { col: 0, row: 2 });
      const result = attackSquare(state, [{ col: 0, row: 1 }], { col: 0, row: 2 });
      expect(forecast.unitDamage).toEqual(result.attackResult.unitDamage);
      // Cornered: the wounded third figure (32 health left) falls as well.
      expect(forecast.healthDamage).toBe(blocked ? 112 : 80);
      expect(forecast.casualties).toBe(blocked ? 3 : 2);
      expect(forecast.retreatCount).toBe(blocked ? 0 : 1);
      expect(forecast.retreats).toEqual(result.attackResult.retreats ?? []);
      expect(forecast.retreatGhosts).toHaveLength(blocked ? 0 : 1);
      for (const ghost of forecast.retreatGhosts) {
        const destination = result.state.grid[ghost.to.row]![ghost.to.col]!;
        expect(ghost.unit).toEqual(destination.units[ghost.slotIndex]!);
        expect(ghost.formationSize).toBe(destination.units.length);
      }
    }
  });
  test('repeated attacks retain partial wounds without RNG or mutating the original', () => {
    const defender = createUnit('infantry', 2, 2);
    const initial = field([[0, 1, createUnit('infantry', 1, 1)], [0, 2, defender]]);
    const original = Math.random; Math.random = () => { throw Error('Unexpected RNG'); };
    try {
      let state: GameState = initial;
      for (let i = 0; i < 3; i++) {
        const forecast = forecastAttack(state, [{ col: 0, row: 1 }], { col: 0, row: 2 });
        const result = attackSquare(state, [{ col: 0, row: 1 }], { col: 0, row: 2 });
        expect(result.attackResult.unitDamage).toEqual(forecast.unitDamage);
        state = confirmHandoff(endTurn(confirmHandoff(endTurn(result.state))));
      }
      expect(state.grid[2]![0]!.units[0]).toMatchObject({ level: 1, wounds: 8 });
      expect(initial.grid[2]![0]!.units[0]).toEqual(defender);
      expect(defender.wounds).toBeUndefined();
    } finally { Math.random = original; }
  });
});

describe('opponent lookahead', () => {
  test('a small volley preserves field guns for the second attack order', () => {
    const musketeers = createUnit('infantry', 1, 5), guns = createUnit('artillery', 1, 5);
    const state = field([[1, 1, musketeers], [1, 0, guns], [1, 2, createUnit('infantry', 2, 1)], [1, 3, createUnit('infantry', 2, 3)]]);
    const original = Math.random;
    let calls = 0; Math.random = () => { calls++; return 0; };
    try {
      const chosen = computerStep(state)!;
      expect(chosen.attackResult?.attackerIds).toEqual([musketeers.id]);
      expect(chosen.state.grid[0]![1]!.units[0]!.hasAttacked).toBe(false);
      expect(calls).toBe(0);
    } finally { Math.random = original; }
  });
  test('maneuver lookahead uses no RNG and prevents an immediate flag capture', () => {
    const state = field([[1, 0, createUnit('infantry', 1, 3)], [0, 0, createUnit('artillery', 1, 3)], [1, 2, createUnit('cavalry', 2, 3)], [2, 3, createUnit('infantry', 2, 3)]]);
    const original = Math.random;
    let calls = 0; Math.random = () => { calls++; return 0.5; };
    try {
      const chosen = computerStep(state);
      expect(chosen).not.toBeNull();
      expect(chosen!.attackResult).toBeUndefined();
      expect(calls).toBe(0);
      const reply = confirmHandoff(endTurn(chosen!.state));
      for (const sq of reply.grid.flat()) for (const unit of sq.units.filter(u => u.owner === reply.currentPlayer)) {
        for (const to of getValidMoves(reply, unit, sq.position)) expect(checkWinCondition(moveUnit(reply, unit.id, sq.position, to))).not.toBe(reply.currentPlayer);
      }
    } finally { Math.random = original; }
  });
});


describe('distinct battlefield roles', () => {
  test('steady front musketeers resist frontal cavalry, but movement and flanking remove protection', () => {
    const riders = createUnit('cavalry', 1, 3), front = createUnit('infantry', 2, 3);
    const musket = createUnit('infantry', 1, 2);
    const state = field([[1, 1, riders], [1, 2, front], [0, 2, musket]]);
    const target = { col: 1, row: 2 };
    expect(previewAttack(state, [{ col: 1, row: 1 }], target).pools[0]!.power).toBe(10);
    const flanked = previewAttack(state, [{ col: 1, row: 1 }, { col: 0, row: 2 }], target);
    expect(flanked.pools.find(p => p.unitId === riders.id)!.modifiers).not.toContain('held line −6');
    expect(flanked.roleNotes.join(' ')).toContain('Flanking bypasses');
    const moved = field([[1, 1, riders], [1, 2, { ...front, hasMoved: true }]]);
    expect(previewAttack(moved, [{ col: 1, row: 1 }], target).pools[0]!.power).toBe(16);
    const distant = field([[1, 1, riders], [1, 2, front], [0, 0, musket]]);
    expect(previewAttack(distant, [{ col: 1, row: 1 }, { col: 0, row: 0 }], target).pools[0]!.power).toBe(10);
  });
  test('charge belongs only to charging cavalry, regardless of attacker iteration order', () => {
    const charging = { ...createUnit('cavalry', 1, 2), hasMoved: true, movedSquares: 1 };
    const waiting = createUnit('cavalry', 1, 2), infantry = createUnit('infantry', 1, 2);
    const enemy = createUnit('cavalry', 2, 5);
    for (const units of [[charging, waiting, infantry], [infantry, waiting, charging]]) {
      const state = field([...units.map(u => [1, 1, u] as [number, number, Unit]), [1, 2, enemy]]);
      const plan = previewAttack(state, [{ col: 1, row: 1 }], { col: 1, row: 2 });
      expect(plan.pools.find(p => p.unitId === charging.id)!.power).toBe(28);
      expect(plan.pools.find(p => p.unitId === waiting.id)!.power).toBe(22);
      expect(plan.pools.find(p => p.unitId === infantry.id)!.power).toBe(22);
      expect(plan.damagePoints).toBe(144);
    }
  });
  test('woods at either end prevent charge; cover still applies at the target', () => {
    const rider = { ...createUnit('cavalry', 1, 2), hasMoved: true, movedSquares: 1 };
    for (const row of [1, 2]) {
      const state = field([[1, 1, rider], [1, 2, createUnit('cavalry', 2, 3)]], [[1, row, 'woods']]);
      const plan = previewAttack(state, [{ col: 1, row: 1 }], { col: 1, row: 2 });
      expect(plan.bonuses).not.toContain('cavalry-charge');
      expect(plan.pools[0]!.power).toBe(row === 2 ? 10 : 16);
      expect(plan.roleNotes.join(' ')).toContain('Woods at either end');
    }
  });
  test('Elite cavalry rides through a held line at full strength', () => {
    const line = createUnit('infantry', 2, 5), from = [{ col: 0, row: 1 }], target = { col: 0, row: 2 };
    const pool = (experience: number) => forecastAttack(field([[0, 1, { ...createUnit('cavalry', 1, 2), experience }], [0, 2, line]]), from, target).pools[0]!;
    expect(pool(4).modifiers).toContain('held line −6');
    expect(pool(6).modifiers).toContain('Elite breaks held line');
    expect(pool(6).power).toBe(pool(4).power + 6 + 7); // No −6 penalty, and Elite +10 instead of Veteran +3.
    const flank = (experience: number) => forecastAttack(field([[0, 1, { ...createUnit('cavalry', 1, 2), experience }],
      [1, 2, { ...createUnit('cavalry', 1, 2), experience }], [0, 2, line]]), [{ col: 0, row: 1 }, { col: 1, row: 2 }], target).roleNotes;
    expect(flank(0)).toContain('Flanking bypasses the musketeers’ held line.');
    expect(flank(6)).not.toContain('Flanking bypasses the musketeers’ held line.');
  });
  test('Elite regiments hold their ground under bombardment', () => {
    const guns = createUnit('artillery', 1, 3), elite = { ...createUnit('infantry', 2, 3), experience: 6 };
    const state = field([[1, 0, guns], [1, 2, elite]]), sources = [{ col: 1, row: 0 }], target = { col: 1, row: 2 };
    const forecast = forecastAttack(state, sources, target);
    expect(forecast.bombardment).toBe(true);
    expect(forecast.casualties).toBe(1);
    expect(forecast.retreatMoves).toEqual([]);
    expect(attackSquare(state, sources, target).attackResult.retreatMoves).toEqual([]);
    expect(forecast.roleNotes).toContain('Bombardment: Elite regiments hold their ground.');
  });
  test('flanking tip only appears when non-Elite cavalry face the held line', () => {
    const line = createUnit('infantry', 2, 5), target = { col: 0, row: 2 };
    const notes = forecastAttack(field([[0, 1, createUnit('infantry', 1, 2)], [1, 2, createUnit('infantry', 1, 2)], [0, 2, line]]),
      [{ col: 0, row: 1 }, { col: 1, row: 2 }], target).roleNotes;
    expect(notes).not.toContain('Flanking bypasses the musketeers’ held line.');
  });
  test('bombardment of a mixed square says only non-Elite survivors fall back', () => {
    const guns = createUnit('artillery', 1, 3), elite = { ...createUnit('infantry', 2, 3), experience: 6 };
    const forecast = forecastAttack(field([[1, 0, guns], [1, 2, elite], [1, 2, createUnit('infantry', 2, 3)]]), [{ col: 1, row: 0 }], { col: 1, row: 2 });
    expect(forecast.roleNotes.join(' ')).toContain('forces non-Elite survivors back');
  });
  test('bombardment pushes a wounded survivor and breaks its held line; a cornered survivor loses a figure', () => {
    const guns = createUnit('artillery', 1, 3), enemy = createUnit('infantry', 2, 3);
    for (const blocked of [false, true]) {
      const placements: Array<[number, number, Unit]> = [[1, 0, guns], [1, 2, enemy]];
      if (blocked) placements.push([1, 3, createUnit('infantry', 1, 1)]);
      const state = field(placements), sources = [{ col: 1, row: 0 }], target = { col: 1, row: 2 };
      const forecast = forecastAttack(state, sources, target);
      const result = attackSquare(state, sources, target);
      expect(forecast.healthDamage).toBe(blocked ? 80 : 60);
      expect(forecast.casualties).toBe(blocked ? 2 : 1);
      expect(forecast.retreatMoves).toEqual(blocked ? [] : [{ unitId: enemy.id, to: { col: 1, row: 3 } }]);
      expect(result.attackResult.retreatMoves).toEqual(forecast.retreatMoves);
      const survivor = result.state.grid.flat().flatMap(sq => sq.units).find(u => u.id === enemy.id)!;
      expect(survivor).toMatchObject(blocked ? { level: 1, wounds: 0, hasMoved: false, shaken: true } : { level: 2, wounds: 20, hasMoved: true, shaken: true });
    }
  });
  test('light distant cannon fire cannot trigger bombardment from a pre-existing wound', () => {
    const state = field([[1, 0, createUnit('artillery', 1, 3)], [1, 3, { ...createUnit('infantry', 2, 3), wounds: 30 }]]);
    const plan = forecastAttack(state, [{ col: 1, row: 0 }], { col: 1, row: 3 });
    expect(plan.bombardment).toBe(false); expect(plan.casualties).toBe(1); expect(plan.retreatMoves).toEqual([]);
  });
});

test('horde training and elite experience affect forecasts and resolved damage for every troop type', () => {
  for (const type of ['infantry', 'cavalry', 'artillery'] as const) {
    const attacker = { ...createUnit(type, 1, 2), experience: 6, maxLevel: 2, powerBonus: 2 };
    const defender = { ...createUnit('infantry', 2, 5), hasMoved: true }; // No held line: training alone differs.
    const state = field([[0, 1, attacker], [0, 2, defender]]);
    const basic = field([[0, 1, { ...attacker, experience: 0, powerBonus: 0 }], [0, 2, defender]]);
    const from = [{ col: 0, row: 1 }], target = { col: 0, row: 2 };
    const forecast = forecastAttack(state, from, target);
    expect(forecast.damagePoints).toBe(forecastAttack(basic, from, target).damagePoints + 24);
    expect(forecast.unitDamage).toEqual(attackSquare(state, from, target).attackResult.unitDamage);
    expect(forecast.pools[0]!.modifiers).toContain('training +12');
  }
});
