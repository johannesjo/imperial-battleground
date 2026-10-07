import { describe, expect, test } from 'bun:test';
import { attackSquare, confirmHandoff, endTurn, moveUnit, moveUnits } from '../actions';
import { BattleRecording, replayBattle, stateFingerprint } from '../commands';
import { createInitialState, createUnit } from '../game-state';
import { forecastAttack } from '../forecast';
import { canDeploy, getValidAttacks, getValidGroupMoves, getValidMoves } from '../rules';
import { randomTerrain } from '../terrain';
import type { GameState, GridRow, Square, Unit } from '../types';
import { RULES_VERSION } from '../types';

function field(placements: Array<[number, number, Unit]>, terrain: Array<[number, number, Square['terrain']]> = []): GameState {
  const state = createInitialState();
  return { ...state, phase: 'playing' as const, grid: state.grid.map((row, r) => row.map((sq, c) => ({ ...sq,
    units: placements.filter(([col, rr]) => col === c && rr === r).map(([, , u]) => u),
    terrain: terrain.find(([col, rr]) => col === c && rr === r)?.[2],
  })) as unknown as GridRow) };
}
const unitAt = (state: GameState, id: string) => state.grid.flat().flatMap(sq => sq.units).find(u => u.id === id);
const nextTurn = (state: GameState) => confirmHandoff(endTurn(state));

describe('shaken regiments', () => {
  test('a broken regiment cannot attack during its next turn, then recovers', () => {
    const attacker = createUnit('infantry', 1, 5), defender = createUnit('infantry', 2, 4), bait = createUnit('infantry', 1, 1);
    let state = field([[0, 1, attacker], [0, 2, defender], [1, 3, bait]]);
    state = attackSquare(state, [{ col: 0, row: 1 }], { col: 0, row: 2 }).state;
    expect(unitAt(state, defender.id)).toMatchObject({ level: 2, shaken: true });
    state = nextTurn(state);
    // Fallen back to A4, next to the bait at B4, yet it cannot fire; it may still move.
    expect(getValidAttacks(state, { col: 0, row: 3 }, defender.id)).toEqual([]);
    const alone = { ...field([[2, 2, unitAt(state, defender.id)!]]), currentPlayer: 2 as const };
    expect(getValidMoves(alone, unitAt(alone, defender.id)!, { col: 2, row: 2 }).length).toBeGreaterThan(0);
    state = nextTurn(nextTurn(state));
    expect(unitAt(state, defender.id)!.shaken).toBeUndefined();
    expect(getValidAttacks(state, { col: 0, row: 3 }, defender.id)).toEqual([{ col: 1, row: 3 }]);
  });
  test('shaken state and advances are part of the fingerprint and survive a replay', () => {
    const plain = field([[0, 1, createUnit('infantry', 1, 2)]]);
    const shaken = field([[0, 1, { ...plain.grid[1]![0]!.units[0]!, shaken: true }]]);
    expect(stateFingerprint(shaken)).not.toBe(stateFingerprint(plain));
    let state = field([[0, 1, createUnit('infantry', 1, 5)], [0, 2, createUnit('infantry', 2, 2)], [1, 3, createUnit('infantry', 2, 4)]]);
    const recording = new BattleRecording();
    const attack = attackSquare(state, [{ col: 0, row: 1 }], { col: 0, row: 2 });
    recording.capture(state, attack.state, attack.attackResult);
    const advanced = moveUnit(attack.state, attack.attackResult.attackerIds[0]!, { col: 0, row: 1 }, { col: 0, row: 2 });
    recording.capture(attack.state, advanced);
    state = nextTurn(advanced);
    expect(replayBattle(recording.export()).at(-1)).toEqual(advanced);
    expect(state.currentPlayer).toBe(2);
  });
});

describe('cornered regiments', () => {
  test('the board edge corners a broken regiment, but Elites and farmhouse garrisons hold', () => {
    const edge = field([[0, 2, createUnit('infantry', 1, 5)], [0, 3, createUnit('infantry', 2, 4)]]);
    const result = attackSquare(edge, [{ col: 0, row: 2 }], { col: 0, row: 3 });
    expect(result.attackResult.cornered).toHaveLength(1);
    expect(result.state.grid[3]![0]!.units[0]).toMatchObject({ level: 1, shaken: true });
    expect(forecastAttack(edge, [{ col: 0, row: 2 }], { col: 0, row: 3 }).corneredCount).toBe(1);

    const elite = field([[0, 2, createUnit('infantry', 1, 5)], [0, 3, { ...createUnit('infantry', 2, 4), experience: 6 }]]);
    expect(attackSquare(elite, [{ col: 0, row: 2 }], { col: 0, row: 3 }).attackResult.cornered).toEqual([]);

    const garrison = field([[0, 1, createUnit('infantry', 1, 5)], [0, 2, createUnit('infantry', 2, 4)]], [[0, 2, 'farmhouse']]);
    const held = attackSquare(garrison, [{ col: 0, row: 1 }], { col: 0, row: 2 });
    expect(held.attackResult.retreats).toEqual([]);
    expect(held.attackResult.cornered).toEqual([]);
    expect(held.state.grid[2]![0]!.units[0]!.shaken).toBeUndefined();
  });
  test('a cornered single-figure survivor is destroyed and the square can be taken', () => {
    const state = field([[0, 2, createUnit('infantry', 1, 5)], [0, 3, createUnit('infantry', 2, 3)]]);
    const result = attackSquare(state, [{ col: 0, row: 2 }], { col: 0, row: 3 });
    expect(result.attackResult.unitDamage[0]).toMatchObject({ damage: 3, destroyed: true, remainingHealth: 0 });
    expect(result.state.grid[3]![0]!.units).toEqual([]);
    expect(result.attackResult.advanceIds).toHaveLength(1);
  });
});

describe('advance after combat', () => {
  test('adjacent line attackers may advance into a cleared square, guns may not, and it lapses at turn end', () => {
    const infantry = createUnit('infantry', 1, 5), guns = createUnit('artillery', 1, 3), defender = createUnit('infantry', 2, 2);
    let state = field([[0, 1, infantry], [0, 0, guns], [0, 2, defender]]);
    const result = attackSquare(state, [{ col: 0, row: 1 }, { col: 0, row: 0 }], { col: 0, row: 2 });
    expect(result.attackResult.advanceIds).toEqual([infantry.id]);
    state = result.state;
    expect(getValidMoves(state, unitAt(state, infantry.id)!, { col: 0, row: 1 })).toEqual([{ col: 0, row: 2 }]);
    expect(getValidMoves(state, unitAt(state, guns.id)!, { col: 0, row: 0 })).toEqual([]);
    const advanced = moveUnit(state, infantry.id, { col: 0, row: 1 }, { col: 0, row: 2 });
    expect(unitAt(advanced, infantry.id)).toMatchObject({ hasMoved: true, hasAttacked: true });
    expect(unitAt(advanced, infantry.id)!.advance).toBeUndefined();
    expect(getValidMoves(advanced, unitAt(advanced, infantry.id)!, { col: 0, row: 2 })).toEqual([]);
    const lapsed = endTurn(state);
    expect(unitAt(lapsed, infantry.id)!.advance).toBeUndefined();
  });
  test('a square that still holds survivors offers no advance', () => {
    const state = field([[0, 1, createUnit('infantry', 1, 2)], [0, 2, createUnit('infantry', 2, 3)]]);
    expect(attackSquare(state, [{ col: 0, row: 1 }], { col: 0, row: 2 }).attackResult.advanceIds).toEqual([]);
  });
  test('a charging formation advances together, even after riding in', () => {
    const a = createUnit('cavalry', 1, 3), b = createUnit('cavalry', 1, 3), defender = createUnit('artillery', 2, 2);
    let state = field([[1, 0, a], [1, 0, b], [1, 2, defender]]);
    state = moveUnits(state, [a.id, b.id], { col: 1, row: 0 }, { col: 1, row: 1 });
    state = attackSquare(state, [{ col: 1, row: 1 }], { col: 1, row: 2 }).state;
    const units = [unitAt(state, a.id)!, unitAt(state, b.id)!];
    expect(getValidGroupMoves(state, units, { col: 1, row: 1 })).toEqual([{ col: 1, row: 2 }]);
    expect(unitAt(moveUnits(state, [a.id, b.id], { col: 1, row: 1 }, { col: 1, row: 2 }), b.id)!.advance).toBeUndefined();
  });
});

describe('advance edge cases', () => {
  test('cavalry clearing a farmhouse is not offered an advance it cannot take', () => {
    const rider = createUnit('cavalry', 1, 5), garrison = { ...createUnit('infantry', 2, 1), wounds: 30 };
    const state = field([[1, 0, rider], [1, 1, garrison]], [[1, 1, 'farmhouse']]);
    expect(attackSquare(state, [{ col: 1, row: 0 }], { col: 1, row: 1 }).attackResult.advanceIds).toEqual([]);
  });
  test("an unused advance never limits the opponent's moves while previewing their reply", () => {
    const musketeer = createUnit('infantry', 2, 5);
    let state: GameState = { ...field([[1, 1, musketeer], [0, 1, createUnit('infantry', 1, 1)]]), currentPlayer: 2 };
    state = attackSquare(state, [{ col: 1, row: 1 }], { col: 0, row: 1 }).state;
    expect(unitAt(state, musketeer.id)!.advance).toEqual({ col: 0, row: 1 });
    // flagExposed looks ahead with the other army to move, then hands the turn back.
    const lookahead = endTurn({ ...state, currentPlayer: 1 });
    expect(unitAt(lookahead, musketeer.id)!.advance).toBeUndefined();
    expect(getValidMoves(lookahead, unitAt(lookahead, musketeer.id)!, { col: 1, row: 1 })).toContainEqual({ col: 1, row: 0 });
  });
  test('replay snapshots reject advances no attack could have granted', () => {
    const guns = { ...createUnit('artillery', 1, 2), advance: { col: 0, row: 1 } };
    const state = field([[0, 0, guns], [2, 3, createUnit('infantry', 2, 2)]]);
    expect(() => replayBattle({ version: 2, rules: RULES_VERSION, initial: state, commands: [], final: stateFingerprint(state) })).toThrow();
  });
});

describe('farmhouses', () => {
  test('only musketeers may enter a farmhouse; cavalry cannot ride through it', () => {
    const infantry = createUnit('infantry', 1, 2), cavalry = createUnit('cavalry', 1, 2);
    const state = field([[0, 0, infantry], [1, 0, cavalry]], [[0, 1, 'farmhouse'], [1, 1, 'farmhouse']]);
    expect(getValidMoves(state, infantry, { col: 0, row: 0 })).toContainEqual({ col: 0, row: 1 });
    const rides = getValidMoves(state, cavalry, { col: 1, row: 0 });
    expect(rides).not.toContainEqual({ col: 1, row: 1 });
    expect(rides).not.toContainEqual({ col: 1, row: 2 });
    expect(rides).toContainEqual({ col: 2, row: 1 });
  });
  test('farmhouses give −8 cover and deny the charge bonus', () => {
    const rider = createUnit('cavalry', 1, 2);
    let state = field([[1, 0, rider], [0, 1, createUnit('infantry', 2, 3)]], [[0, 1, 'farmhouse']]);
    state = moveUnit(state, rider.id, { col: 1, row: 0 }, { col: 1, row: 1 });
    const pool = forecastAttack(state, [{ col: 1, row: 1 }], { col: 0, row: 1 }).pools[0]!;
    expect(pool.modifiers).toContain('farmhouse −8');
    expect(pool.modifiers).toContain('farmhouse prevents charge bonus');
  });
  test('farmhouses are rare, never on home rows, and never block deployment', () => {
    let seed = 7;
    const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    let farmhouses = 0, woods = 0;
    for (let i = 0; i < 400; i++) {
      const map = randomTerrain({ symmetric: i % 2 === 0 }, random);
      for (const [row, terrains] of map.entries()) for (const terrain of terrains) {
        if (terrain === 'farmhouse') { farmhouses++; expect(row === 1 || row === 2).toBe(true); }
        if (terrain === 'woods') woods++;
      }
    }
    expect(farmhouses).toBeGreaterThan(0);
    expect(farmhouses * 2).toBeLessThan(woods);
    expect(canDeploy(field([], [[0, 0, 'farmhouse']]), 1, { col: 0, row: 0 })).toBe(false);
  });
});
