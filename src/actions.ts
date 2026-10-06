// src/actions.ts
import type { AttackResult, GameState, GridRow, Player, Position, Unit } from './types';
import { ARTILLERY_VULNERABILITY_THRESHOLD, MIN_THRESHOLD, MAX_THRESHOLD, MAX_UNITS_PER_SQUARE, D40 } from './types';
import { calculateBonuses, calculateThreshold, getArtilleryThreshold, rollD40Attack, distributeDamage } from './combat';
import { getSquare, getHomeRow, getReserve } from './game-state';
import { getValidAttacks, getValidMoves, getValidGroupMoves, canDeploy } from './rules';

function mapGrid(
  state: GameState,
  fn: (sq: GridRow[number], col: number, row: number) => GridRow[number]
): readonly GridRow[] {
  return state.grid.map((gridRow, r) =>
    gridRow.map((sq, c) => fn(sq, c, r)) as unknown as GridRow
  );
}

function addUnitToSquare(state: GameState, pos: Position, unit: Unit): GameState {
  const grid = mapGrid(state, (sq, c, r) => {
    if (r === pos.row && c === pos.col) {
      return { ...sq, units: [...sq.units, unit] };
    }
    return sq;
  });
  return { ...state, grid };
}

function removeUnitFromSquare(state: GameState, pos: Position, unitId: string): GameState {
  const grid = mapGrid(state, (sq, c, r) => {
    if (r === pos.row && c === pos.col) {
      return { ...sq, units: sq.units.filter(u => u.id !== unitId) };
    }
    return sq;
  });
  return { ...state, grid };
}

/** Reinforcements arrive exhausted; deployment uses their activation, not an attack order. */
export function deployUnit(state: GameState, unitId: string, target: Position): GameState {
  const reserve = getReserve(state, state.currentPlayer);
  const unit = reserve.find(u => u.id === unitId);
  if (!unit) return state;

  const homeRow = getHomeRow(state.currentPlayer);
  if (target.row !== homeRow || !canDeploy(state, state.currentPlayer, target)) return state;

  const deployed: Unit = { ...unit, hasMoved: true, hasAttacked: true, movedSquares: 0 };

  let newState = addUnitToSquare(state, target, deployed);
  const newReserve = reserve.filter(u => u.id !== unitId);

  if (state.currentPlayer === 1) {
    newState = { ...newState, p1Reserve: newReserve };
  } else {
    newState = { ...newState, p2Reserve: newReserve };
  }

  return newState;
}

/** Move a unit using its activation. */
export function moveUnit(
  state: GameState,
  unitId: string,
  from: Position,
  to: Position
): GameState {
  const sq = getSquare(state, from);
  if (!sq) return state;

  const unit = sq.units.find(u => u.id === unitId);
  if (!unit) return state;

  if (!getValidMoves(state, unit, from).some(p => p.col === to.col && p.row === to.row)) return state;
  const distance = Math.abs(to.col - from.col) + Math.abs(to.row - from.row);
  const movedUnit: Unit = { ...unit, hasMoved: true, movedSquares: distance };

  let newState = removeUnitFromSquare(state, from, unitId);
  newState = addUnitToSquare(newState, to, movedUnit);

  return newState;
}

/** Move a formation using each unit’s activation. */
export function moveUnits(
  state: GameState,
  unitIds: string[],
  from: Position,
  to: Position
): GameState {
  if (unitIds.length === 0) return state;

  const sq = getSquare(state, from);
  if (!sq) return state;

  const units = unitIds.map(id => sq.units.find(u => u.id === id)).filter((u): u is Unit => !!u);
  if (units.length !== unitIds.length || new Set(unitIds).size !== unitIds.length) return state;
  if (!getValidGroupMoves(state, units, from).some(p => p.col === to.col && p.row === to.row)) return state;

  const distance = Math.abs(to.col - from.col) + Math.abs(to.row - from.row);
  let newState = state;
  for (const unit of units) {
    const movedUnit: Unit = { ...unit, hasMoved: true, movedSquares: distance };
    newState = removeUnitFromSquare(newState, from, unit.id);
    newState = addUnitToSquare(newState, to, movedUnit);
  }

  return newState;
}

function resetPlayerUnits(state: GameState, player: Player): GameState {
  const grid = mapGrid(state, (sq) => ({
    ...sq,
    units: sq.units.map(u =>
      u.owner === player
        ? { ...u, hasMoved: false, hasAttacked: false, movedSquares: 0 }
        : u
    ),
  }));
  return { ...state, grid };
}

/** End the current player's turn. Resets next player's unit flags, switches player. */
export function endTurn(state: GameState): GameState {
  const nextPlayer: Player = state.currentPlayer === 1 ? 2 : 1;
  const nextTurn = nextPlayer === 1 ? state.turnNumber + 1 : state.turnNumber;

  const newState = resetPlayerUnits(state, nextPlayer);

  return {
    ...newState,
    currentPlayer: nextPlayer,
    actionPoints: state.maxActionPoints,
    selectedSquare: null,
    phase: 'handoff',
    turnNumber: nextTurn,
  };
}

/** Confirm the handoff screen and resume play. */
export function confirmHandoff(state: GameState): GameState {
  return { ...state, phase: 'playing' };
}

function emptyResult(fromSquares: Position[], target: Position): AttackResult {
  return {
    attackerIds: [],
    attackerSquares: fromSquares,
    targetSquare: target,
    totalDice: 0,
    threshold: 0,
    hits: 0,
    bonuses: [],
    unitDamage: [],
    hasMelee: false,
    hasArtillery: false,
  };
}

/** Shared forecast and resolution inputs; UI and AI use the exact combat rules. */
export function previewAttack(state: GameState, fromSquares: Position[], target: Position, unitIds?: string[]) {
  const attackersBySquare = new Map<string, Unit[]>();
  for (const from of fromSquares) {
    const key = `${from.col},${from.row}`;
    const eligible = getSquare(state, from)?.units.filter(u =>
      u.owner === state.currentPlayer && (!unitIds || unitIds.includes(u.id)) &&
      getValidAttacks(state, from, u.id).some(t => t.col === target.col && t.row === target.row)
    ) ?? [];
    if (eligible.length) attackersBySquare.set(key, eligible);
  }
  const allAttackers = [...attackersBySquare.values()].flat();
  const defenders = getSquare(state, target)?.units.filter(u => u.owner !== state.currentPlayer) ?? [];
  const bonuses = calculateBonuses(attackersBySquare);
  const exposedGuns = defenders.length > 0 && defenders.every(u => u.type === 'artillery');
  const cover = getSquare(state, target)?.terrain === 'woods' ? 4 : 0;
  const threshold = Math.max(MIN_THRESHOLD, Math.min(MAX_THRESHOLD, calculateThreshold(bonuses) + (exposedGuns ? ARTILLERY_VULNERABILITY_THRESHOLD : 0)) - cover);
  const terrainNotes: string[] = cover ? ['Woods cover: −10 percentage points to incoming accuracy.'] : [];
  const pools: Array<{ unitId: string; type: Unit['type']; dice: number; threshold: number; distance: number }> = [];
  for (const [key, units] of attackersBySquare) {
    const [col, row] = key.split(',').map(Number);
    const hill = getSquare(state, { col: col!, row: row! })?.terrain === 'hill';
    if (hill && units.some(u => u.type === 'artillery')) terrainNotes.push(`Hill at ${String.fromCharCode(65 + col!)}${row! + 1}: field guns gain +10 percentage points.`);
    for (const unit of units) {
      pools.push({ unitId: unit.id, type: unit.type, distance: Math.abs(target.row - Number(key.split(',')[1])), dice: unit.level, threshold: unit.type === 'artillery'
        ? Math.max(MIN_THRESHOLD, Math.min(MAX_THRESHOLD, getArtilleryThreshold(Math.abs(target.row - row!)) + (hill ? 4 : 0) - cover)) : threshold });
    }
  }
  const totalDice = allAttackers.reduce((sum, u) => sum + u.level, 0);
  const meleeDice = allAttackers.filter(u => u.type !== 'artillery').reduce((sum, u) => sum + u.level, 0);
  const expectedDamage = pools.reduce((sum, pool) => sum + pool.dice * pool.threshold / D40, 0);
  const missChancePct = 100 * pools.reduce((p, pool) => p * (1 - pool.threshold / D40) ** pool.dice, 1);
  const attackerSquares = [...attackersBySquare.keys()].map(key => {
    const [col, row] = key.split(',').map(Number);
    return { col: col!, row: row! };
  });
  return { allAttackers, attackerSquares, defenders, bonuses, threshold, pools, totalDice, meleeDice, terrainNotes,
    artilleryDice: totalDice - meleeDice, expectedDamage, missChancePct,
    hitChancePct: totalDice ? Math.round(100 * expectedDamage / totalDice) : 0 };
}

/** Resolve one coordinated attack, spending one attack order. */
export function attackSquare(
  state: GameState, fromSquares: Position[], target: Position, unitIds?: string[], random = Math.random
): { state: GameState; attackResult: AttackResult } {
  const plan = previewAttack(state, fromSquares, target, unitIds);
  const { allAttackers, defenders, bonuses, threshold, totalDice } = plan;
  if (state.actionPoints <= 0 || !allAttackers.length || !defenders.length) {
    return { state, attackResult: emptyResult(fromSquares, target) };
  }
  const hits = plan.pools.reduce((sum, pool) => sum + rollD40Attack(pool.dice, pool.threshold, random), 0);
  const unitDamage = distributeDamage(hits, allAttackers, defenders, random);

  // Mark only participating attackers as hasAttacked
  const attackerIds = new Set(allAttackers.map(u => u.id));
  let newState: GameState = {
    ...state,
    grid: mapGrid(state, (sq, c, r) => {
      const isAttackerSquare = fromSquares.some(f => f.row === r && f.col === c);
      if (!isAttackerSquare) return sq;
      return {
        ...sq,
        units: sq.units.map(u =>
          attackerIds.has(u.id) ? { ...u, hasAttacked: true } : u
        ),
      };
    }),
  };

  // Apply damage to defenders, removing destroyed units
  newState = {
    ...newState,
    grid: mapGrid(newState, (sq, c, r) => {
      if (r !== target.row || c !== target.col) return sq;
      const updatedUnits = sq.units
        .map(u => {
          const dmgEntry = unitDamage.find(d => d.unitId === u.id);
          if (!dmgEntry) return u;
          return { ...u, level: u.level - dmgEntry.damage };
        })
        .filter(u => u.level > 0);
      return { ...sq, units: updatedUnits };
    }),
  };

  // Losing two strength in one assault breaks a surviving regiment's formation.
  // This is deterministic and shown in the rules; a blocked retreat stays in place.
  const retreats: Position[] = [];
  for (const damage of unitDamage) {
    if (damage.destroyed || damage.damage < 2) continue;
    const unit = getSquare(newState, target)?.units.find(u => u.id === damage.unitId);
    if (!unit) continue;
    const to = { col: target.col, row: target.row + (unit.owner === 1 ? -1 : 1) };
    const destination = getSquare(newState, to);
    if (!destination || destination.units.length >= MAX_UNITS_PER_SQUARE || destination.units.some(u => u.owner !== unit.owner)) continue;
    newState = removeUnitFromSquare(newState, target, unit.id);
    newState = addUnitToSquare(newState, to, unit);
    retreats.push(to);
  }

  return {
    state: { ...newState, actionPoints: state.actionPoints - 1 },
    attackResult: {
      attackerIds: allAttackers.map(u => u.id),
      attackerSquares: plan.attackerSquares,
      targetSquare: target,
      totalDice,
      threshold,
      hits,
      bonuses,
      unitDamage,
      retreats,
      hasMelee: plan.meleeDice > 0,
      hasArtillery: allAttackers.some(u => u.type === 'artillery'),
    },
  };
}

/** Check flag capture first, then army elimination (including reserves). */
export function checkWinCondition(state: GameState): Player | null {
  // A breakthrough onto the central enemy home square captures the standard.
  for (const player of [1, 2] as const) {
    const enemyHome = getHomeRow(player === 1 ? 2 : 1);
    if (getSquare(state, { col: 1, row: enemyHome })?.units.some(u => u.owner === player)) return player;
  }
  const p1OnGrid = state.grid.some(row =>
    row.some(sq => sq.units.some(u => u.owner === 1))
  );
  const p1InReserve = state.p1Reserve.length > 0;
  const p2OnGrid = state.grid.some(row =>
    row.some(sq => sq.units.some(u => u.owner === 2))
  );
  const p2InReserve = state.p2Reserve.length > 0;

  if (!p2OnGrid && !p2InReserve) return 1;
  if (!p1OnGrid && !p1InReserve) return 2;

  return null;
}
