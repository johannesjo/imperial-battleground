// A tripwire for RULES_VERSION: a fixed grid of attacks and moves, on scripted boards across every
// troop type, terrain, stack and flank, and each scenario's starting armies, must end exactly as recorded. No AI is involved, so this
// fails only when rules change outcomes. Then bump RULES_VERSION in src/types.ts, update GOLDEN, and
// follow the rest of the bump checklist in DEPLOYMENT.md ("Rules versions").
import { expect, test } from 'bun:test';
import { attackSquare, checkWinCondition, confirmHandoff, endTurn, moveUnit, overwatchVolley, standTo } from '../actions';
import { stateFingerprint } from '../commands';
import { createDeploymentState } from '../deployment';
import { createInitialState, createUnit } from '../game-state';
import { getValidMoves } from '../rules';
import { RULES_VERSION, SCENARIOS } from '../types';
import type { GameState, GridRow, Square, Unit, UnitType } from '../types';

/** The recorded results, hashed, and the rules version they were recorded under. */
const GOLDEN = { rules: 9, fingerprint: 'e595d6fc-2025' };

type Terrain = NonNullable<Square['terrain']>;
const TARGET = { col: 1, row: 2 };
// Red stacks on the target square.
const DEFENDERS: Array<Array<[UnitType, Partial<Unit>?]>> = [
  [['infantry']], [['cavalry']], [['artillery']], [['infantry', { square: true }]],
  [['infantry'], ['infantry']], [['infantry'], ['artillery']], [['cavalry'], ['infantry'], ['infantry']],
];
// Blue attackers by [col, row, type]: front, flank, guns at range one and two, a charge after a move.
const ATTACKS: Array<Array<[number, number, UnitType, Partial<Unit>?]>> = [
  [[1, 1, 'infantry']], [[1, 1, 'cavalry']], [[1, 1, 'cavalry', { hasMoved: true, movedSquares: 1 }]],
  [[1, 0, 'artillery']], [[1, 1, 'artillery']], [[0, 2, 'cavalry']],
  [[1, 1, 'infantry'], [0, 2, 'cavalry']], [[1, 1, 'infantry'], [0, 2, 'infantry'], [2, 2, 'cavalry']],
  [[1, 1, 'cavalry'], [1, 0, 'artillery']],
];
// Red's rear row: one regiment (room to fall back), or full squares (hemmed in).
const REARS = [1, 3];

const unit = (type: UnitType, owner: 1 | 2, level: number, id: string, extra: Partial<Unit> = {}): Unit =>
  ({ ...createUnit(type, owner, level), id, ...extra });
const at = (col: number, row: number, u: Unit): [number, number, Unit] => [col, row, u];
/** `terrain` on the target square; `ground` everywhere else, under the attackers too. */
function board(units: Array<[number, number, Unit]>, terrain: Terrain, ground: Terrain): GameState {
  const state = createInitialState();
  return { ...state, phase: 'playing', currentPlayer: 1, actionPoints: 2, maxActionPoints: 2, p1Reserve: [], p2Reserve: [],
    grid: state.grid.map((row, r) => row.map((sq, c) => ({ ...sq, terrain: r === TARGET.row && c === TARGET.col ? terrain : ground,
      units: units.filter(([col, rr]) => col === c && rr === r).map(([, , u]) => u) })) as unknown as GridRow) };
}

test('the rules grid ends as recorded; bump RULES_VERSION when rules change outcomes', () => {
  const results: unknown[] = [], seen = { fallback: 0, cornered: 0, advance: 0 };
  for (const terrain of ['plain', 'woods', 'hill', 'farmhouse'] as Terrain[]) for (const ground of ['plain', 'hill'] as Terrain[])
    for (const defenders of DEFENDERS)
    for (const attackers of ATTACKS) for (const rear of REARS) for (const level of [1, 3]) {
      const state = board([
        ...defenders.map(([type, extra], i) => at(TARGET.col, TARGET.row, unit(type, 2, level, `red-${i}`, extra))),
        ...attackers.map(([col, row, type, extra], i) => at(col, row, unit(type, 1, 3, `blue-${i}`, extra))),
        ...(rear === 1 ? [at(2, 3, unit('infantry', 2, 1, 'rear'))]
          : [0, 1, 2].flatMap(col => [0, 1, 2].map(n => at(col, 3, unit('infantry', 2, 1, `rear-${col}-${n}`))))),
      ], terrain, ground);
      const sources = [...new Map(attackers.map(([col, row]) => [`${col},${row}`, { col, row }])).values()];
      const { state: after, attackResult } = attackSquare(state, sources, TARGET);
      if (attackResult.retreatMoves?.length) seen.fallback++;
      if (attackResult.cornered?.length) seen.cornered++;
      if (attackResult.advanceIds?.length) seen.advance++;
      // The next turn shows lasting effects, such as shaken regiments, and Red's movement rules.
      const next = confirmHandoff(endTurn(after));
      const moves = next.grid.flat().flatMap(sq => sq.units.filter(u => u.owner === next.currentPlayer).map(u => getValidMoves(next, u, sq.position)));
      // Who has won, if anyone: an army left with only guns has lost (rules 8).
      results.push([stateFingerprint(after), stateFingerprint(next), attackResult.damagePoints, moves, checkWinCondition(after)]);
    }
  // Starting armies too, by fingerprint (rules state only). Ids come from a global counter: renumber them.
  const renumber = (list: Unit[]) => list.map((u, i) => ({ ...u, id: `${u.owner}-${i}` }));
  for (const scenario of SCENARIOS) {
    const start = createDeploymentState(scenario);
    results.push(stateFingerprint({ ...start, p1Reserve: renumber(start.p1Reserve), p2Reserve: renumber(start.p2Reserve) }));
  }
  // Stand to on the classic board (rules 9): each troop type steps next to an ambush, on open ground and into woods.
  for (const type of ['infantry', 'cavalry', 'warriors'] as UnitType[]) for (const ground of ['plain', 'woods'] as Terrain[]) {
    const mover = unit(type, 2, 3, 'mover');
    const state = board([at(0, 1, unit('infantry', 1, 3, 'guard')), at(2, 0, unit('infantry', 1, 1, 'flank')), at(0, 3, mover)], 'plain', 'plain');
    const red = confirmHandoff(endTurn(standTo(state, { col: 0, row: 1 })));
    const ambushed = { ...red, grid: red.grid.map((row, r) => row.map(sq => r === 2 && sq.position.col === 0 ? { ...sq, terrain: ground } : sq)) as GameState['grid'] };
    const after = moveUnit(ambushed, mover.id, { col: 0, row: 3 }, { col: 0, row: 2 });
    expect(overwatchVolley(after)).toBeDefined();
    results.push([stateFingerprint(after), stateFingerprint(confirmHandoff(endTurn(after)))]);
  }
  for (const key of ['fallback', 'cornered', 'advance'] as const) expect(seen[key]).toBeGreaterThan(0);
  const data = JSON.stringify(results);
  let hash = 2166136261;
  for (let i = 0; i < data.length; i++) hash = Math.imul(hash ^ data.charCodeAt(i), 16777619);
  expect({ rules: RULES_VERSION, fingerprint: `${(hash >>> 0).toString(16).padStart(8, '0')}-${results.length}` }).toEqual(GOLDEN);
});
