// src/rules.ts
import type { GameState, Position, Unit, Player } from './types';
import { GRID_COLS, GRID_ROWS, MAX_UNITS_PER_SQUARE } from './types';
import { getSquare, getHomeRow } from './game-state';
import { isNative } from './combat';

function isInBounds(pos: Position): boolean {
  return pos.col >= 0 && pos.col < GRID_COLS && pos.row >= 0 && pos.row < GRID_ROWS;
}

/** Only musketeers can garrison a farmhouse; horses and guns cannot enter or ride through it. */
export function canEnterTerrain(state: GameState, pos: Position, unit: Unit): boolean {
  return getSquare(state, pos)?.terrain !== 'farmhouse' || unit.type === 'infantry';
}

/** Whether the unit may stand in the square: in bounds, enterable, room and no enemies. */
export function canFitInSquare(state: GameState, pos: Position, unit: Unit): boolean {
  const sq = getSquare(state, pos);
  if (!sq || !canEnterTerrain(state, pos, unit)) return false;
  return sq.units.length < MAX_UNITS_PER_SQUARE && sq.units.every(u => u.owner === unit.owner);
}

const ORTHOGONAL: readonly Position[] = [
  { col: 0, row: -1 },
  { col: 0, row: 1 },
  { col: -1, row: 0 },
  { col: 1, row: 0 },
];

/** Command Cards: the musketeers on a Forced March this turn may move two tiles. */
export const forcedMarch = (state: GameState, unit: Unit) => state.cards?.march === unit.id && unit.type === 'infantry';
/** Command Cards: the regiment on a Feint may still move after attacking this turn. */
export const feinting = (state: GameState, unit: Unit) => state.cards?.feint === unit.id && !unit.hasMoved;

/** Returns all valid positions a unit can move to from its current position */
export function getValidMoves(state: GameState, unit: Unit, from: Position): Position[] {
  if (unit.owner !== state.currentPlayer) return [];
  const advance = unit.advance && canFitInSquare(state, unit.advance, unit) ? [unit.advance] : [];
  // A Feint card lets a regiment that has attacked still make its move, or advance.
  if (feinting(state, unit)) {
    const moves = stepMoves(state, unit, from);
    return [...moves, ...advance.filter(a => !moves.some(m => m.col === a.col && m.row === a.row))];
  }
  // Victors may advance into the square they just cleared, even after attacking or charging.
  if (unit.advance) return advance;
  if (unit.hasMoved || unit.hasAttacked) return [];
  return stepMoves(state, unit, from);
}

/** Where a regiment could march from `from` on its own move. */
function stepMoves(state: GameState, unit: Unit, from: Position): Position[] {

  const moves: Position[] = [];
  const homeRow = getHomeRow(unit.owner);
  const engaged = isEngaged(state, from, unit.owner);
  // Native troops are never pinned: they melt away from an enemy line and slip along it.
  const allowed = (pos: Position) => isNative(unit) || !engaged || !isEngaged(state, pos, unit.owner);

  if (unit.type === 'artillery') {
    // Artillery: 1 square, home row only
    for (const dir of ORTHOGONAL) {
      const to: Position = { col: from.col + dir.col, row: from.row + dir.row };
      if (isInBounds(to) && to.row === homeRow && canFitInSquare(state, to, unit) && allowed(to)) {
        moves.push(to);
      }
    }
    return moves;
  }

  // Infantry: 1 square orthogonal, or two on a Forced March
  if (unit.type === 'infantry' && !forcedMarch(state, unit)) {
    for (const dir of ORTHOGONAL) {
      const to: Position = { col: from.col + dir.col, row: from.row + dir.row };
      if (isInBounds(to) && canFitInSquare(state, to, unit) && allowed(to)) {
        moves.push(to);
      }
    }
    return moves;
  }

  // Cavalry and warriors (and marching musketeers): up to 2 squares orthogonal, can change direction
  if (isFast(unit) || forcedMarch(state, unit)) {
    for (const dir of ORTHOGONAL) {
      const step1: Position = { col: from.col + dir.col, row: from.row + dir.row };
      if (isInBounds(step1) && canFitInSquare(state, step1, unit) && allowed(step1)) {
        moves.push(step1);
        // Both stop when entering enemy control.
        if (isEngaged(state, step1, unit.owner)) continue;
        const step2: Position = { col: step1.col + dir.col, row: step1.row + dir.row };
        if (isInBounds(step2) && canFitInSquare(state, step2, unit) && allowed(step2)) {
          moves.push(step2);
        }
      }
      // L-shaped 2-square moves (change direction after first step)
      if (isInBounds(step1) && !hasEnemyUnits(state, step1, unit.owner) && canEnterTerrain(state, step1, unit) && allowed(step1) && !isEngaged(state, step1, unit.owner)) {
        for (const dir2 of ORTHOGONAL) {
          if (dir2.col === -dir.col && dir2.row === -dir.row) continue; // no backtracking
          if (dir2.col === dir.col && dir2.row === dir.row) continue; // already handled
          const step2: Position = { col: step1.col + dir2.col, row: step1.row + dir2.row };
          if (
            isInBounds(step2) &&
            canFitInSquare(state, step2, unit) && allowed(step2) &&
            !(step2.col === from.col && step2.row === from.row) // no returning to start
          ) {
            // Avoid duplicates
            if (!moves.some(m => m.col === step2.col && m.row === step2.row)) {
              moves.push(step2);
            }
          }
        }
      }
    }
    return moves;
  }

  return moves;
}

/** Cavalry and Native warriors move two squares, and may still attack after moving one. */
export const isFast = (unit: Unit) => unit.type === 'cavalry' || unit.type === 'warriors';

/** Returns positions where all units can move together: squares every unit could reach on its own.
 *  Mixed formations march one square orthogonally; formations of only cavalry and warriors take
 *  their full two-square routes, and any formation with guns stays on the home row. All units must
 *  not have moved yet. */
export function getValidGroupMoves(state: GameState, units: Unit[], from: Position): Position[] {
  if (units.length < 2) return [];
  const advance = units[0]!.advance;
  if (advance && units.every(u => u.advance?.col === advance.col && u.advance.row === advance.row)) {
    const sq = getSquare(state, advance);
    return sq && units.every(u => canFitInSquare(state, advance, u)) && sq.units.length + units.length <= MAX_UNITS_PER_SQUARE ? [advance] : [];
  }
  if (units.some(u => u.hasMoved || u.hasAttacked)) return [];

  const allFast = units.every(isFast);
  const candidates = getValidMoves(state, units[0]!, from);
  return candidates.filter(to =>
    (allFast || Math.abs(to.col - from.col) + Math.abs(to.row - from.row) === 1) &&
    units.every(unit => getValidMoves(state, unit, from).some(p => p.col === to.col && p.row === to.row)) &&
    (getSquare(state, to)?.units.length ?? 3) + units.length <= MAX_UNITS_PER_SQUARE
  );
}

/** Checks whether a player can deploy a unit to the given position */
export function canDeploy(state: GameState, player: Player, target: Position): boolean {
  const homeRow = getHomeRow(player);
  if (target.row !== homeRow) return false;
  if (!isInBounds(target)) return false;
  const sq = getSquare(state, target);
  if (!sq || sq.terrain === 'farmhouse') return false;
  return sq.units.length < MAX_UNITS_PER_SQUARE && sq.units.every(u => u.owner === player);
}

function canUnitAttack(unit: Unit): boolean {
  if (unit.hasAttacked || unit.shaken) return false;
  if (unit.type === 'infantry' && unit.hasMoved) return false;
  if (unit.type === 'artillery' && unit.hasMoved) return false;
  if (isFast(unit) && unit.hasMoved && unit.movedSquares > 1) return false;
  return true;
}

function hasEnemyUnits(state: GameState, pos: Position, attackerOwner: Player): boolean {
  const sq = getSquare(state, pos);
  if (!sq) return false;
  return sq.units.some(u => u.owner !== attackerOwner);
}

/** Returns all valid positions that units at `from` can attack.
 *  If unitId is provided, only considers that specific unit. */
export function getValidAttacks(state: GameState, from: Position, unitId?: string): Position[] {
  const sq = getSquare(state, from);
  if (!sq) return [];

  let attackers = sq.units.filter(u => canUnitAttack(u));
  if (unitId) {
    attackers = attackers.filter(u => u.id === unitId);
  }
  if (attackers.length === 0) return [];

  const owner = attackers[0]!.owner;
  const targets: Position[] = [];

  const hasAdjacentAttacker = attackers.some(u => u.type !== 'artillery');
  const hasArtillery = attackers.some(u => u.type === 'artillery');

  if (hasAdjacentAttacker) {
    for (const dir of ORTHOGONAL) {
      const target: Position = { col: from.col + dir.col, row: from.row + dir.row };
      if (isInBounds(target) && hasEnemyUnits(state, target, owner)) {
        targets.push(target);
      }
    }
  }

  if (hasArtillery) {
    for (let r = 0; r < GRID_ROWS; r++) {
      if (r === from.row) continue;
      const target: Position = { col: from.col, row: r };
      if (hasEnemyUnits(state, target, owner) && !targets.some(t => t.col === target.col && t.row === target.row)) {
        targets.push(target);
      }
    }
  }

  return targets;
}

/** Adjacent enemy infantry/cavalry hold a line; guns do not pin units. */
export function isEngaged(state: GameState, pos: Position, owner: Player): boolean {
  return ORTHOGONAL.some(d => getSquare(state, { col: pos.col + d.col, row: pos.row + d.row })
    ?.units.some(u => u.owner !== owner && u.type !== 'artillery'));
}

/** The route used by both the movement preview and the march animation. */
export function movementRoute(state: GameState, unit: Unit, from: Position, to: Position): Position[] {
  const dc = to.col - from.col, dr = to.row - from.row;
  if (Math.abs(dc) + Math.abs(dr) < 2) return [from, to];
  if (!dc || !dr) return [from, { col: from.col + Math.sign(dc), row: from.row + Math.sign(dr) }, to];
  const via = [{ col: to.col, row: from.row }, { col: from.col, row: to.row }].find(p =>
    !hasEnemyUnits(state, p, unit.owner) && canEnterTerrain(state, p, unit) && !isEngaged(state, p, unit.owner));
  return via ? [from, via, to] : [];
}
