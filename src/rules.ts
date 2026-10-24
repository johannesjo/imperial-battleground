// src/rules.ts
import type { GameState, Position, Unit, Player } from './types';
import { MAX_UNITS_PER_SQUARE } from './types';
import { boardRows, getSquare, getHomeRow, inBounds } from './game-state';
import { isNative } from './combat';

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
  const homeRow = getHomeRow(unit.owner, state);
  const engaged = isEngaged(state, from, unit.owner);
  // Native troops are never pinned: they melt away from an enemy line and slip along it.
  const allowed = (pos: Position) => isNative(unit) || !engaged || !isEngaged(state, pos, unit.owner);

  if (unit.type === 'artillery') {
    // Artillery: 1 square, home row only
    for (const dir of ORTHOGONAL) {
      const to: Position = { col: from.col + dir.col, row: from.row + dir.row };
      if (inBounds(state, to) && to.row === homeRow && canFitInSquare(state, to, unit) && allowed(to)) {
        moves.push(to);
      }
    }
    return moves;
  }

  // Infantry: 1 square orthogonal, or two on a Forced March
  if (unit.type === 'infantry' && !forcedMarch(state, unit)) {
    for (const dir of ORTHOGONAL) {
      const to: Position = { col: from.col + dir.col, row: from.row + dir.row };
      if (inBounds(state, to) && canFitInSquare(state, to, unit) && allowed(to)) {
        moves.push(to);
      }
    }
    return moves;
  }

  // Cavalry and warriors (and marching musketeers): up to 2 squares orthogonal, can change direction
  if (isFast(unit) || forcedMarch(state, unit)) {
    for (const dir of ORTHOGONAL) {
      const step1: Position = { col: from.col + dir.col, row: from.row + dir.row };
      if (!inBounds(state, step1) || !allowed(step1)) continue;
      if (canFitInSquare(state, step1, unit)) moves.push(step1);
      // They may pass through friendly tiles, even full ones, but stop when entering enemy control.
      if (hasEnemyUnits(state, step1, unit.owner) || !canEnterTerrain(state, step1, unit) || isEngaged(state, step1, unit.owner)) continue;
      for (const dir2 of ORTHOGONAL) {
        if (dir2.col === -dir.col && dir2.row === -dir.row) continue; // no backtracking
        const step2: Position = { col: step1.col + dir2.col, row: step1.row + dir2.row };
        if (inBounds(state, step2) && canFitInSquare(state, step2, unit) && allowed(step2) &&
          !moves.some(m => m.col === step2.col && m.row === step2.row)) {
          moves.push(step2);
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
  const homeRow = getHomeRow(player, state);
  if (target.row !== homeRow) return false;
  if (!inBounds(state, target)) return false;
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

/** Field guns reach four tiles along their column: the whole board, classic or Open Field, so no home row is out of reach. */
export const ARTILLERY_RANGE = 4;

/** Whether one unit at `from` can attack `target`: getValidAttacks for that unit alone, without listing every target. */
export function canAttack(state: GameState, unit: Unit, from: Position, target: Position): boolean {
  if (!canUnitAttack(unit) || !inBounds(state, target) || !hasEnemyUnits(state, target, unit.owner)) return false;
  return unit.type === 'artillery' ? target.col === from.col && target.row !== from.row && Math.abs(target.row - from.row) <= ARTILLERY_RANGE
    : Math.abs(target.col - from.col) + Math.abs(target.row - from.row) === 1;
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
      if (inBounds(state, target) && hasEnemyUnits(state, target, owner)) {
        targets.push(target);
      }
    }
  }

  if (hasArtillery) {
    for (let r = 0; r < boardRows(state); r++) {
      if (r === from.row || Math.abs(r - from.row) > ARTILLERY_RANGE) continue;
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

/** Empty tiles and friendly tiles under enemy control: where riders stop and from which units can only withdraw. */
export function enemyControl(state: GameState, owner: Player): Position[] {
  return state.grid.flat().filter(sq => !hasEnemyUnits(state, sq.position, owner) && isEngaged(state, sq.position, owner)).map(sq => sq.position);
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
