// src/actions.ts
import type { AttackResult, BonusType, GameState, GridRow, Player, Position, Unit } from './types';
import { AMBUSH_POWER, ARTILLERY_VULNERABILITY_POWER, CANISTER_POWER, MOMENTUM_ORDERS, RETURN_FIRE_POWER, OPEN_GROUND_PENALTY, HILL_GUN_POWER, DEFAULT_AP, OPENING_TURNS, MIN_POWER, MAX_POWER, FIGURE_HP, TERRAIN_COVER, SQUARE_CAVALRY_COVER, SQUARE_GUN_POWER, WOODS_COVER } from './types';
import { calculateBonuses, calculatePower, getArtilleryPower, distributeDamage, defenceOrder, isElite, figureHp, isBrave } from './combat';
import { getSquare, getHomeRow, getReserve, reserveLeft } from './game-state';
import { getValidAttacks, getValidMoves, getValidGroupMoves, canDeploy, canEnterTerrain, canFitInSquare, isFast } from './rules';
import { troopPowerBonus } from './ranks';
import { afterAttackCards, dugIn, nextTurnCards, volleyBonus } from './cards';

function mapGrid(
  state: GameState,
  fn: (sq: GridRow[number], col: number, row: number) => GridRow[number]
): readonly GridRow[] {
  return state.grid.map((gridRow, r) =>
    gridRow.map((sq, c) => fn(sq, c, r)) as unknown as GridRow
  );
}

/** Drop a spent advance: it is offered once, right after the attack. */
function withoutAdvance({ advance: _, ...unit }: Unit): Unit {
  return unit;
}

/** Marching off, advancing or falling back breaks an infantry square. */
function marching({ square: _, ...unit }: Unit): Unit {
  return withoutAdvance(unit);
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

/** Deploy several reinforcements to one square in order; those that no longer fit stay in reserve. */
export function deployUnits(state: GameState, unitIds: string[], target: Position): GameState {
  return unitIds.reduce((next, id) => deployUnit(next, id, target), state);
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
  const movedUnit: Unit = { ...marching(unit), hasMoved: true, movedSquares: distance };

  let newState = removeUnitFromSquare(state, from, unitId);
  newState = addUnitToSquare(newState, to, movedUnit);

  return newState;
}

/** Musketeers here that could form square: the mover's infantry that have not acted this turn.
 *  Every musketeer regiment there must join (or already stand in square), so the front one is covered. */
export function squareFormers(state: GameState, pos: Position): Unit[] {
  if (state.actionPoints <= 0) return [];
  const infantry = getSquare(state, pos)?.units.filter(u => u.owner === state.currentPlayer && u.type === 'infantry') ?? [];
  const formers = infantry.filter(u => !u.hasMoved && !u.hasAttacked && !u.square);
  return infantry.every(u => u.square || formers.includes(u)) ? formers : [];
}

/** Every eligible musketeer regiment in the square forms square for one attack order.
 *  It uses their activation; the square holds until they move or break. */
export function formSquare(state: GameState, pos: Position): GameState {
  const ids = squareFormers(state, pos).map(u => u.id);
  if (!ids.length) return state;
  const grid = mapGrid(state, (sq, c, r) => r === pos.row && c === pos.col
    ? { ...sq, units: sq.units.map(u => ids.includes(u.id) ? { ...u, square: true, hasMoved: true, movedSquares: 0 } : u) }
    : sq);
  return { ...state, grid, actionPoints: state.actionPoints - 1 };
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
    const movedUnit: Unit = { ...marching(unit), hasMoved: true, movedSquares: distance };
    newState = removeUnitFromSquare(newState, from, unit.id);
    newState = addUnitToSquare(newState, to, movedUnit);
  }

  return newState;
}

const same = (a: Position, b: Position) => a.col === b.col && a.row === b.row;

/** Moves the whole selection to `to`, or returns `state` unchanged if any regiment cannot get there.
 *  A formation on one tile marches together; otherwise each regiment makes its own move in turn,
 *  so victors advancing from several tiles, or alongside fresh troops, can still move as one. */
export function moveSelection(state: GameState, selectedUnitIds: string[], selectedSquares: Position[], to: Position): GameState {
  const units = locateSelection(state, selectedUnitIds, selectedSquares);
  if (!units) return state;
  if (units.length === 1) return moveUnit(state, units[0]!.unit.id, units[0]!.from, to);
  const from = units[0]!.from;
  if (units.every(u => same(u.from, from)) && getValidGroupMoves(state, units.map(u => u.unit), from).some(p => same(p, to))) {
    return moveUnits(state, selectedUnitIds, from, to);
  }
  let next = state;
  for (const { unit, from } of units) {
    const moved = moveUnit(next, unit.id, from, to);
    if (moved === next) return state;
    // Taking the flag ends the battle: the rest stay put, so the order records as one regiment's move.
    if (checkWinCondition(moved)) return moved;
    next = moved;
  }
  return next;
}

/** Each selected regiment with the tile it stands on, or null if one is missing. */
export function locateSelection(state: GameState, selectedUnitIds: string[], selectedSquares: Position[]): Array<{ unit: Unit; from: Position }> | null {
  const units = selectedUnitIds.map(id => {
    const from = selectedSquares.find(p => getSquare(state, p)?.units.some(u => u.id === id));
    const unit = from && getSquare(state, from)!.units.find(u => u.id === id);
    return from && unit ? { unit, from } : null;
  });
  return units.every(u => u !== null) ? units as Array<{ unit: Unit; from: Position }> : null;
}

function resetPlayerUnits(state: GameState, player: Player): GameState {
  const grid = mapGrid(state, (sq) => ({
    ...sq,
    units: sq.units.map(u =>
      u.owner === player
        ? { ...withoutAdvance(u), hasMoved: false, hasAttacked: false, movedSquares: 0 }
        : u
    ),
  }));
  return { ...state, grid };
}

/** Opening orders apply on each army's first OPENING_TURNS turns; both armies' nth turns share a turn number.
 *  Any reserve orders left come on top, counted last (see reserveLeft). */
export function ordersPerTurn(state: GameState, player: Player, turn = state.turnNumber): number {
  return DEFAULT_AP + (state.extraOrders?.[player] ?? 0) + (turn <= OPENING_TURNS ? state.openingOrders?.[player] ?? 0 : 0)
    + (state.reserveOrders?.[player] ?? 0);
}

/** Shaken regiments recover once their own turn has passed; unused advances lapse. */
function recoverPlayerUnits(state: GameState, player: Player): GameState {
  if (!state.grid.some(row => row.some(sq => sq.units.some(u => u.owner === player && (u.shaken || u.advance))))) return state;
  const grid = mapGrid(state, (sq) => ({
    ...sq,
    units: sq.units.map(u => {
      if (u.owner !== player || (!u.shaken && !u.advance)) return u;
      const { shaken: _, ...rest } = withoutAdvance(u);
      return rest;
    }),
  }));
  return { ...state, grid };
}

/** End the current player's turn. Resets next player's unit flags, switches player. */
export function endTurn(state: GameState): GameState {
  const nextPlayer: Player = state.currentPlayer === 1 ? 2 : 1;
  const nextTurn = nextPlayer === 1 ? state.turnNumber + 1 : state.turnNumber;

  const newState = resetPlayerUnits(recoverPlayerUnits(state, state.currentPlayer), nextPlayer);
  const orders = ordersPerTurn(state, nextPlayer, nextTurn);
  // Whatever reserve the finished turn did not reach stays for later turns.
  const reserveOrders = state.reserveOrders?.[state.currentPlayer] !== undefined
    ? { reserveOrders: { ...state.reserveOrders, [state.currentPlayer]: reserveLeft(state) } } : {};

  const held = state.holdTurns !== undefined && nextPlayer === 1 && nextTurn > state.holdTurns;
  const winner = held ? (state.winner ?? checkWinCondition(state) ?? 1) : state.winner;
  const { momentum: _, ...rest } = newState;
  return {
    ...rest,
    ...reserveOrders,
    winner,
    currentPlayer: nextPlayer,
    actionPoints: orders,
    maxActionPoints: orders,
    selectedSquare: null,
    phase: winner ? 'game-over' : 'handoff',
    turnNumber: nextTurn,
    ...state.cards ? { cards: nextTurnCards(state.cards, nextPlayer) } : {},
  };
}

/** Confirm the handoff screen and resume play. */
export function confirmHandoff(state: GameState): GameState {
  return state.phase === 'game-over' ? state : { ...state, phase: 'playing' };
}

function emptyResult(fromSquares: Position[], target: Position): AttackResult {
  return {
    attackerIds: [],
    attackerSquares: fromSquares,
    targetSquare: target,
    totalShots: 0,
    power: 0,
    damagePoints: 0,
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
  const bonuses: BonusType[] = calculateBonuses(attackersBySquare).filter(b => b !== 'cavalry-charge');
  const targetTerrain = getSquare(state, target)?.terrain ?? 'plain';
  const front = defenceOrder(defenders)[0];
  const square = !!front?.square;
  const roleNotes: string[] = [];
  const exposedGuns = defenders.length > 0 && defenders.every(u => u.type === 'artillery');
  // A Dig In card gives open ground woods cover; it never adds to the cover terrain already gives.
  const dug = dugIn(state, target) && WOODS_COVER > (TERRAIN_COVER[targetTerrain] ?? 0);
  const cover = dug ? WOODS_COVER : TERRAIN_COVER[targetTerrain] ?? 0;
  const coverName = dug ? 'dug in' : targetTerrain;
  const power = Math.max(MIN_POWER, Math.min(MAX_POWER, calculatePower(bonuses) + (exposedGuns ? ARTILLERY_VULNERABILITY_POWER : 0)) - cover);
  const terrainNotes: string[] = dug ? [`Dug in: −${cover} damage per incoming shot.`]
    : cover ? [`${targetTerrain === 'farmhouse' ? 'Farmhouse' : 'Woods'} cover: −${cover} damage per incoming shot.`] : [];
  const volley = volleyBonus(state);
  if (targetTerrain === 'farmhouse') terrainNotes.push('Garrisoned musketeers never fall back from a farmhouse.');
  const pools: Array<{ unitId: string; type: Unit['type']; brave?: true; shots: number; power: number; distance: number; modifiers: string[] }> = [];
  for (const [key, units] of attackersBySquare) {
    const [col, row] = key.split(',').map(Number);
    const hill = getSquare(state, { col: col!, row: row! })?.terrain === 'hill';
    if (hill && units.some(u => u.type === 'artillery')) terrainNotes.push(`Hill at ${String.fromCharCode(65 + col!)}${row! + 1}: field guns gain +${HILL_GUN_POWER} damage per shot.`);
    for (const unit of units) {
      const distance = Math.abs(target.row - row!);
      const modifiers: string[] = [];
      let unitPower = power;
      if (unit.type === 'artillery') {
        const canister = distance === 1 && !!state.canister?.includes(state.currentPlayer);
        unitPower = Math.max(MIN_POWER, Math.min(MAX_POWER, (canister ? CANISTER_POWER : getArtilleryPower(distance)) + (hill ? HILL_GUN_POWER : 0) - cover));
        if (square) unitPower = Math.min(MAX_POWER, unitPower + SQUARE_GUN_POWER);
        if (canister) modifiers.push(`canister ${CANISTER_POWER}`);
        if (hill) modifiers.push(`hill +${HILL_GUN_POWER}`);
        if (square) modifiers.push(`square +${SQUARE_GUN_POWER}`);
      } else if (unit.type === 'cavalry') {
        const charging = unit.hasMoved && unit.movedSquares === 1;
        const openCharge = charging && !cover && getSquare(state, { col: col!, row: row! })?.terrain !== 'woods';
        if (openCharge) {
          unitPower = Math.max(MIN_POWER, Math.min(MAX_POWER, calculatePower(bonuses.filter(b => b !== 'cavalry-charge')) + 6 + (exposedGuns ? ARTILLERY_VULNERABILITY_POWER : 0)) - cover);
          modifiers.push('charge +6');
          if (!bonuses.includes('cavalry-charge')) bonuses.push('cavalry-charge');
        } else if (charging) modifiers.push(dug ? 'dug in prevents charge bonus' : targetTerrain === 'farmhouse' ? 'farmhouse prevents charge bonus' : 'woods prevent charge bonus');
        if (square) { unitPower = Math.max(MIN_POWER, unitPower - SQUARE_CAVALRY_COVER); modifiers.push(`square −${SQUARE_CAVALRY_COVER}`); }
      } else if (unit.type === 'warriors') {
        // Warriors strike hardest from cover and struggle against volleys in the open.
        const ambush = getSquare(state, { col: col!, row: row! })?.terrain === 'woods';
        unitPower = Math.max(MIN_POWER, Math.min(MAX_POWER, unitPower + (ambush ? AMBUSH_POWER : -OPEN_GROUND_PENALTY)));
        modifiers.push(ambush ? `ambush +${AMBUSH_POWER}` : `open ground −${OPEN_GROUND_PENALTY}`);
      }
      if (cover) modifiers.push(`${coverName} −${cover}`);
      if (exposedGuns && unit.type !== 'artillery') modifiers.push('exposed guns +4');
      const training = troopPowerBonus(unit);
      if (training) {
        unitPower += training;
        modifiers.push(`rank & upgrades +${training}`);
      }
      if (volley) {
        unitPower += volley;
        modifiers.push(`volley +${volley}`);
      }
      pools.push({ unitId: unit.id, type: unit.type, ...isBrave(unit) ? { brave: true as const } : {}, distance, shots: unit.level, power: unitPower, modifiers });
    }
  }
  if (square && allAttackers.some(u => u.type === 'cavalry')) roleNotes.push(`Square formation: cavalry deal ${SQUARE_CAVALRY_COVER} less damage per rider.`);
  if (square && allAttackers.some(u => u.type === 'artillery')) roleNotes.push(`Square formation: packed ranks take +${SQUARE_GUN_POWER} damage per gun.`);
  if (pools.some(p => p.modifiers.includes(`canister ${CANISTER_POWER}`))) roleNotes.push(`Canister shot: field guns deal ${CANISTER_POWER} damage per figure at range 1.`);
  if (pools.some(p => p.modifiers.includes('woods prevent charge bonus'))) roleNotes.push('Woods at either end prevent the cavalry charge bonus.');
  if (pools.some(p => p.modifiers.includes('farmhouse prevents charge bonus'))) roleNotes.push('Cavalry cannot charge into a farmhouse.');
  if (pools.some(p => p.modifiers.includes('dug in prevents charge bonus'))) roleNotes.push('Cavalry cannot charge troops that are dug in.');
  if (volley && pools.length) roleNotes.push(`Volley card: +${volley} damage per figure on this attack.`);
  if (pools.some(p => p.modifiers.includes(`ambush +${AMBUSH_POWER}`))) roleNotes.push(`Ambush: warriors attacking from woods deal +${AMBUSH_POWER} damage per figure.`);
  if (pools.some(p => p.modifiers.includes(`open ground −${OPEN_GROUND_PENALTY}`))) roleNotes.push(`Open ground: warriors attacking from outside woods deal ${OPEN_GROUND_PENALTY} less damage per figure.`);
  const bombardment = pools.filter(p => p.type === 'artillery').reduce((sum, p) => sum + p.shots * p.power, 0) >= FIGURE_HP;
  const holds = (u: Unit) => isElite(u) || (targetTerrain === 'farmhouse' && u.type === 'infantry');
  const steady = defenders.filter(holds).length;
  if (bombardment && steady === defenders.length) roleNotes.push(targetTerrain === 'farmhouse' ? 'Bombardment: the farmhouse garrison holds its ground.' : 'Bombardment: Elite regiments hold their ground.');
  else if (bombardment) roleNotes.push(`Bombardment: 40+ gun damage forces ${steady ? targetTerrain === 'farmhouse' ? 'the other ' : 'non-Elite ' : ''}survivors back after one figure lost; with no room behind, they are cornered and lose another.`);
  const totalShots = allAttackers.reduce((sum, u) => sum + u.level, 0);
  const lineShots = allAttackers.filter(u => u.type !== 'artillery').reduce((sum, u) => sum + u.level, 0);
  const damage = pools.reduce((sum, pool) => sum + pool.shots * pool.power / FIGURE_HP, 0);
  const damagePoints = pools.reduce((sum, pool) => sum + pool.shots * pool.power, 0);
  const attackerSquares = [...attackersBySquare.keys()].map(key => {
    const [col, row] = key.split(',').map(Number);
    return { col: col!, row: row! };
  });
  return { allAttackers, attackerSquares, defenders, bonuses, power, pools, totalShots, lineShots, terrainNotes,
    gunShots: totalShots - lineShots, damage, damagePoints, roleNotes, bombardment };
}

/** Resolve one coordinated attack, spending one attack order. */
export function attackSquare(
  state: GameState, fromSquares: Position[], target: Position, unitIds?: string[]
): { state: GameState; attackResult: AttackResult } {
  const plan = previewAttack(state, fromSquares, target, unitIds);
  const { allAttackers, defenders, bonuses, power, totalShots } = plan;
  if (state.actionPoints <= 0 || !allAttackers.length || !defenders.length) {
    return { state, attackResult: emptyResult(fromSquares, target) };
  }
  const unitDamage = distributeDamage(plan.damagePoints, defenders);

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
          return { ...u, level: u.level - dmgEntry.damage, wounds: dmgEntry.wounds };
        })
        .filter(u => u.level > 0);
      return { ...sq, units: updatedUnits };
    }),
  };

  // Losing two figures breaks formation; substantial gunfire lowers this to one. Broken regiments
  // fall back one square and are shaken for their army's next turn. With no room behind them
  // (board edge, a full square or the enemy) they are cornered and lose one more figure instead.
  // Elites and musketeers garrisoning a farmhouse hold their ground. All of this is deterministic.
  const retreats: Position[] = [];
  const retreatMoves: Array<{ unitId: string; to: Position }> = [];
  const cornered: string[] = [];
  const garrison = getSquare(state, target)?.terrain === 'farmhouse';
  for (const [index, damage] of unitDamage.entries()) {
    if (damage.destroyed || damage.damage < (plan.bombardment ? 1 : 2)) continue;
    const unit = getSquare(newState, target)?.units.find(u => u.id === damage.unitId);
    if (!unit || isElite(unit) || (garrison && unit.type === 'infantry')) continue;
    const to = { col: target.col, row: target.row + (unit.owner === 1 ? -1 : 1) };
    if (canFitInSquare(newState, to, unit)) {
      newState = removeUnitFromSquare(newState, target, unit.id);
      newState = addUnitToSquare(newState, to, { ...marching(unit), hasMoved: true, movedSquares: 1, shaken: true });
      retreats.push(to);
      retreatMoves.push({ unitId: unit.id, to });
      continue;
    }
    // The wounded front figure falls; the survivors stand shaken.
    const hp = figureHp(unit), level = unit.level - 1;
    const remaining = level * hp;
    unitDamage[index] = { ...damage, damage: damage.damage + 1, healthDamage: damage.healthDamage + damage.remainingHealth - remaining,
      remainingHealth: remaining, wounds: 0, destroyed: level === 0 };
    newState = level > 0 ? { ...newState, grid: mapGrid(newState, (sq, c, r) => r === target.row && c === target.col
      ? { ...sq, units: sq.units.map(u => u.id === unit.id ? { ...marching(u), level, wounds: 0, shaken: true } : u) } : sq) }
      : removeUnitFromSquare(newState, target, unit.id);
    cornered.push(unit.id);
  }

  // Defenders other than guns that hold the tile unshaken fire back at the attacking tile beside it with the most
  // figures in the assault (the first in grid order on a tie). Guns firing from further off, and attacks that break or clear the tile, escape it.
  const fire = returnFire(newState, target, allAttackers.map(u => u.id), plan.attackerSquares);
  if (fire) {
    const ids = new Set(fire.damage.map(d => d.unitId));
    newState = { ...newState, grid: mapGrid(newState, (sq, c, r) => r !== fire.from.row || c !== fire.from.col ? sq : {
      ...sq, units: sq.units.flatMap(u => {
        const hit = ids.has(u.id) && fire.damage.find(d => d.unitId === u.id)!;
        return !hit ? [u] : hit.destroyed ? [] : [{ ...u, level: u.level - hit.damage, wounds: hit.wounds }];
      }) }) };
  }
  // Momentum: the first tile an army clears each turn earns it another attack order.
  const cleared = !getSquare(newState, target)?.units.length;
  const momentum = cleared && !state.momentum;

  // Clearing the square lets the line troops that attacked it advance into it this turn.
  const advanceIds = getSquare(newState, target)?.units.length ? [] : allAttackers
    .filter(u => u.type !== 'artillery' && canEnterTerrain(newState, target, u) && plan.attackerSquares.some(p => Math.abs(p.col - target.col) + Math.abs(p.row - target.row) === 1 &&
      getSquare(newState, p)?.units.some(v => v.id === u.id)))
    .map(u => u.id);
  if (advanceIds.length) newState = { ...newState, grid: mapGrid(newState, sq => sq.units.some(u => advanceIds.includes(u.id))
    ? { ...sq, units: sq.units.map(u => advanceIds.includes(u.id) ? { ...u, advance: target } : u) } : sq) };

  return {
    state: { ...newState, actionPoints: state.actionPoints - 1 + (momentum ? MOMENTUM_ORDERS : 0), ...momentum ? { momentum: true as const } : {},
      ...state.cards ? { cards: afterAttackCards(state.cards) } : {} },
    attackResult: {
      attackerIds: allAttackers.map(u => u.id),
      attackerSquares: plan.attackerSquares,
      targetSquare: target,
      totalShots,
      power,
      damagePoints: unitDamage.reduce((sum, d) => sum + d.healthDamage, 0),
      bonuses,
      unitDamage,
      retreats,
      retreatMoves,
      cornered,
      advanceIds,
      ...fire ? { returnFire: fire.damage, returnFireSquare: fire.from } : {},
      ...momentum ? { momentum } : {},
      hasMelee: plan.lineShots > 0,
      hasArtillery: allAttackers.some(u => u.type === 'artillery'),
    },
  };
}

/** Return fire after an assault: the attacking tile next to the target that takes it, and the losses
 *  there. Null when no unshaken defender other than a gun holds the tile or no attacker stands beside it. */
function returnFire(state: GameState, target: Position, attackerIds: string[], attackerSquares: Position[]) {
  const square = getSquare(state, target);
  // Guns cannot be turned and reloaded in time, so only line troops fire back.
  const shooters = square?.units.filter(u => u.owner !== state.currentPlayer && !u.shaken && u.type !== 'artillery') ?? [];
  if (!shooters.length) return null;
  const exposed = (from: Position) => getSquare(state, from)?.units.filter(u => attackerIds.includes(u.id)) ?? [];
  const from = attackerSquares.filter(p => distance(p, target) === 1 && exposed(p).length)
    // Ties go to the first tile in grid order, so the outcome never depends on the order regiments were picked.
    .reduce<Position | null>((best, p) => !best || figures(exposed(p)) > figures(exposed(best))
      || (figures(exposed(p)) === figures(exposed(best)) && (p.row - best.row || p.col - best.col) < 0) ? p : best, null);
  if (!from) return null;
  const cover = TERRAIN_COVER[getSquare(state, from)?.terrain ?? 'plain'] ?? 0;
  const points = shooters.reduce((sum, u) => sum + u.level * Math.max(MIN_POWER, RETURN_FIRE_POWER + troopPowerBonus(u) - cover), 0);
  return { from, damage: distributeDamage(points, exposed(from)) };
}
const figures = (units: Unit[]) => units.reduce((n, u) => n + u.level, 0);

export interface ChargeApproach { via: Position; moved: GameState }
export interface Ride { ids: string[]; from: Position; via: Position }
export interface RidePlan { rides: Ride[]; moved: GameState; squares: Position[]; ids: string[] }

const distance = (a: Position, b: Position) => Math.abs(a.col - b.col) + Math.abs(a.row - b.row);

/** One-square approaches for a cavalry formation that end next to the target. */
function rideOptions(state: GameState, ids: string[], from: Position, target: Position): Ride[] {
  const units = ids.map(id => getSquare(state, from)?.units.find(u => u.id === id));
  // Cavalry and Native warriors may both move one square and still attack.
  if (!units.length || units.some(u => !u || !isFast(u) || u.owner !== state.currentPlayer)) return [];
  const destinations = units.length === 1 ? getValidMoves(state, units[0]!, from) : getValidGroupMoves(state, units as Unit[], from);
  return destinations.filter(via => distance(via, from) === 1 && distance(via, target) === 1).map(via => ({ ids, from, via }));
}

/** Cavalry formations each ride one square, one after another, then attack together with any
 *  supporting regiments already in range, all as a single order. Searches every combination of
 *  approach squares (a formation may also sit out) and keeps the most damaging plan, preferring
 *  fewer riders on a tie. With `split`, a square's cavalry may also divide into smaller rides or
 *  leave some riders behind. The search is capped so a crowded board stays responsive. */
export function planRides(state: GameState, groups: Array<{ ids: string[]; from: Position }>, target: Position,
  support: { squares: Position[]; ids: string[] } = { squares: [], ids: [] }, split = false): RidePlan | null {
  if (state.actionPoints <= 0 || !getSquare(state, target)?.units.some(u => u.owner !== state.currentPlayer)) return null;
  // Only formations two squares away can ride one square into contact; skipping the rest keeps
  // their split enumeration from eating the search budget.
  groups = groups.filter(g => distance(g.from, target) === 2);
  let best: (RidePlan & { damage: number; riders: number }) | null = null;
  let budget = 1500;
  const search = (current: GameState, index: number, rides: Ride[], remaining = groups[0]?.ids ?? []): void => {
    if (--budget < 0) return;
    if (index < groups.length && !remaining.length) { search(current, index + 1, rides, groups[index + 1]?.ids ?? []); return; }
    if (index === groups.length) {
      if (!rides.length) return;
      const squares = [...rides.map(r => r.via), ...support.squares].filter((p, i, all) => all.findIndex(q => distance(p, q) === 0) === i);
      const ids = [...support.ids, ...rides.flatMap(r => r.ids)];
      const plan = previewAttack(current, squares, target, ids);
      if (!rides.every(r => r.ids.every(id => plan.pools.some(p => p.unitId === id)))) return;
      const riders = rides.reduce((n, r) => n + r.ids.length, 0);
      if (!best || plan.damagePoints > best.damage || (plan.damagePoints === best.damage && riders < best.riders)) {
        best = { rides, moved: current, squares, ids, damage: plan.damagePoints, riders };
      }
      return;
    }
    const group = groups[index]!;
    if (!split) {
      // The whole formation rides together or sits out.
      for (const ride of rideOptions(current, group.ids, group.from, target)) search(applyRide(current, ride), index + 1, [...rides, ride], groups[index + 1]?.ids ?? []);
      search(current, index + 1, rides, groups[index + 1]?.ids ?? []);
      return;
    }
    // Each partition is enumerated once: the first remaining rider rides with some subset of the
    // others or sits out; whoever is left may ride separately afterwards. Larger rides are tried
    // first so that, if the budget runs out on a crowded board, the plans found already use everyone.
    const [first, ...others] = remaining;
    for (let mask = (1 << others.length) - 1; mask >= 0; mask--) {
      const ids = [first!, ...others.filter((_, i) => mask & (1 << i))];
      const rest = others.filter((_, i) => !(mask & (1 << i)));
      for (const ride of rideOptions(current, ids, group.from, target)) search(applyRide(current, ride), index, [...rides, ride], rest);
    }
    search(current, index, rides, others);
  };
  search(state, 0, []);
  if (!best) return null;
  const { rides, moved, squares, ids } = best as RidePlan;
  return { rides, moved, squares, ids };
}

function applyRide(state: GameState, ride: Ride): GameState {
  return ride.ids.length === 1 ? moveUnit(state, ride.ids[0]!, ride.from, ride.via) : moveUnits(state, ride.ids, ride.from, ride.via);
}

/** One cavalry formation rides one square and charges as a single order. */
export function chargeApproach(state: GameState, unitIds: string[], from: Position, target: Position,
  support: { squares: Position[]; ids: string[] } = { squares: [], ids: [] }): ChargeApproach | null {
  const plan = planRides(state, [{ ids: unitIds, from }], target, support);
  return plan && { via: plan.rides[0]!.via, moved: plan.moved };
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
