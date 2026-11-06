// src/actions.ts
import type { AttackResult, BonusType, GameState, GridRow, Player, Position, Unit } from './types';
import { AMBUSH_POWER, ARTILLERY_VULNERABILITY_POWER, CANISTER_POWER, RETURN_FIRE_POWER, OPEN_GROUND_PENALTY, HILL_GUN_POWER, DEFAULT_AP, OPENING_TURNS, MIN_POWER, MAX_POWER, FIGURE_HP, OVERWATCH_POWER, TERRAIN_COVER, SQUARE_CAVALRY_COVER, SQUARE_GUN_POWER, LONG_GUN_RANGE, RAIN_MUSKET_PENALTY } from './types';
import { calculateBonuses, calculatePower, getArtilleryPower, distributeDamage, defenceOrder, isElite, figureHp, isBrave, returnFireShooter } from './combat';
import { flagSquare, getSquare, getHomeRow, getReserve, reserveLeft } from './game-state';
import { canAttack, getValidMoves, getValidGroupMoves, canDeploy, canEnterTerrain, canFitInSquare, isFast } from './rules';
import { troopPowerBonus } from './ranks';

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

/** Marching off, advancing or falling back breaks an infantry square, and ends a Stand to. */
function marching({ square: _, alert: __, ...unit }: Unit): Unit {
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

  const homeRow = getHomeRow(state.currentPlayer, state);
  if (target.row !== homeRow || !canDeploy(state, state.currentPlayer, target)) return state;

  const deployed: Unit = { ...unit, hasMoved: true, hasAttacked: true, movedSquares: 0 };

  let newState = addUnitToSquare(state, target, deployed);
  const newReserve = reserve.filter(u => u.id !== unitId);

  if (state.currentPlayer === 1) {
    newState = { ...newState, p1Reserve: newReserve };
  } else {
    newState = { ...newState, p2Reserve: newReserve };
  }

  return overwatch(newState, [unitId], target);
}

/** Deploy several reinforcements to one square in order; those that no longer fit stay in reserve.
 *  A Stand to volley halts the rest, which stay in reserve. */
export function deployUnits(state: GameState, unitIds: string[], target: Position): GameState {
  let next = state;
  for (const id of unitIds) {
    next = deployUnit(next, id, target);
    if (overwatchVolley(next)) break;
  }
  return next;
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

  return overwatch(newState, [unitId], to);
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

/** The selected musketeers here that could stand to, i.e. the mover's infantry that have not acted this turn. */
export function standToRegiments(state: GameState, pos: Position, ids?: readonly string[]): Unit[] {
  if (state.actionPoints <= 0) return [];
  return getSquare(state, pos)?.units.filter(u => u.owner === state.currentPlayer && u.type === 'infantry'
    && !u.hasMoved && !u.hasAttacked && !u.alert && !u.shaken && (!ids || ids.includes(u.id))) ?? [];
}

/** Stand to: for one attack order, musketeers here go on alert, using their activation. During the
 *  enemy's next turn they fire at the first enemy regiments that move or deploy next to their tile. */
export function standTo(state: GameState, pos: Position, ids?: readonly string[]): GameState {
  const alert = standToRegiments(state, pos, ids).map(u => u.id);
  if (!alert.length) return state;
  const grid = mapGrid(state, (sq, c, r) => r === pos.row && c === pos.col
    ? { ...sq, units: sq.units.map(u => alert.includes(u.id) ? { ...u, alert: true, hasMoved: true, movedSquares: 0 } : u) }
    : sq);
  return { ...state, grid, actionPoints: state.actionPoints - 1 };
}

/** The Stand to volley that a move or deploy set off, with the board just before it was fired. */
const volleys = new WeakMap<GameState, { moved: GameState; attack: AttackResult }>();
export const overwatchVolley = (state: GameState) => volleys.get(state);
/** `to` is `from` with the battle marked decided: it keeps the volley that `from` set off. */
export function keepVolley(from: GameState, to: GameState): GameState {
  const volley = volleys.get(from);
  if (volley) volleys.set(to, volley);
  return to;
}

/** Rain soaks the powder: musketeers deal less, whether they attack, fire back or stand to. */
export const wetPowder = (state: GameState, unit: Unit) => state.weather === 'rain' && unit.type === 'infantry' ? RAIN_MUSKET_PENALTY : 0;

/** Damage per figure of a Stand to volley before cover and rank: less in rain. */
export const standToPower = (state: GameState) => OVERWATCH_POWER - (state.weather === 'rain' ? RAIN_MUSKET_PENALTY : 0);

const ORTHOGONAL = [{ col: 0, row: -1 }, { col: 0, row: 1 }, { col: -1, row: 0 }, { col: 1, row: 0 }] as const;

/** Regiments `ids` have just arrived at `at`. Enemy musketeers standing to on the tiles beside it fire
 *  once, together: OVERWATCH_POWER per figure, less the arrival tile's cover. Arrivals that lose two figures break
 *  and are driven away from the heaviest fire; their move still happened. Having fired early, the shooters sit out
 *  their army's next turn (Unit.volleyed). */
function overwatch(state: GameState, ids: readonly string[], at: Position): GameState {
  const shooters = ORTHOGONAL.flatMap(d => {
    const from = { col: at.col + d.col, row: at.row + d.row };
    return (getSquare(state, from)?.units ?? []).filter(u => u.alert && !u.shaken && u.owner !== state.currentPlayer).map(unit => ({ unit, from }));
  });
  const arrivals = getSquare(state, at)?.units.filter(u => ids.includes(u.id)) ?? [];
  if (!shooters.length || !arrivals.length) return state;
  const cover = TERRAIN_COVER[getSquare(state, at)?.terrain ?? 'plain'] ?? 0;
  const points = shooters.reduce((sum, { unit }) => sum + unit.level * Math.max(MIN_POWER, OVERWATCH_POWER + troopPowerBonus(unit) - wetPowder(state, unit) - cover), 0);
  const unitDamage = distributeDamage(points, arrivals);
  const shooterIds = shooters.map(s => s.unit.id);
  const squares = shooters.map(s => s.from).filter((p, i, all) => all.findIndex(q => same(p, q)) === i);
  let next: GameState = { ...state, grid: mapGrid(state, (sq, c, r) => {
    if (squares.some(p => p.col === c && p.row === r)) return { ...sq, units: sq.units.map(u => shooterIds.includes(u.id) ? { ...(({ alert: _, ...rest }) => rest)(u), volleyed: true } : u) };
    if (r !== at.row || c !== at.col) return sq;
    return { ...sq, units: sq.units.flatMap(u => {
      const hit = unitDamage.find(d => d.unitId === u.id);
      return !hit ? [u] : hit.destroyed ? [] : [{ ...u, level: u.level - hit.damage, wounds: hit.wounds }];
    }) };
  }) };
  const figuresAt = (p: Position) => shooters.filter(s => same(s.from, p)).reduce((n, s) => n + s.unit.level, 0);
  const heaviest = squares.reduce((best, p) => figuresAt(p) > figuresAt(best) || (figuresAt(p) === figuresAt(best) && (p.row - best.row || p.col - best.col) < 0) ? p : best);
  const broken = breakRegiments(next, at, unitDamage, 2, () => away(heaviest, at), getSquare(state, at)?.terrain === 'farmhouse');
  // Broken in their own turn, they stay shaken through their army's next turn too, like any other break.
  const shaken = [...broken.retreatMoves.map(m => m.unitId), ...broken.cornered];
  next = shaken.length ? { ...broken.state, grid: mapGrid(broken.state, sq => sq.units.some(u => shaken.includes(u.id))
    ? { ...sq, units: sq.units.map(u => shaken.includes(u.id) ? { ...u, shakenNext: true } : u) } : sq) } : broken.state;
  const attack: AttackResult = { attackerIds: shooterIds, attackerSquares: squares, targetSquare: at,
    totalShots: shooters.reduce((n, s) => n + s.unit.level, 0), power: Math.max(MIN_POWER, standToPower(state) - cover),
    damagePoints: broken.unitDamage.reduce((sum, d) => sum + d.healthDamage, 0), bonuses: [], unitDamage: broken.unitDamage,
    retreats: broken.retreats, retreatMoves: broken.retreatMoves, cornered: broken.cornered, advanceIds: [],
    hasMelee: true, hasArtillery: false, overwatch: true };
  volleys.set(next, { moved: state, attack });
  return next;
}

/** Whether a regiment driven back can stand at `to`. Never the enemy's flag: being pushed there is no capture. */
function roomToGiveGround(state: GameState, to: Position, unit: Unit): boolean {
  return canFitInSquare(state, to, unit) && !same(to, flagSquare(state, unit.owner === 1 ? 2 : 1));
}

/** One step from `from` toward `to` and on past it: the way a regiment hit from `from` is driven. */
function away(from: Position, to: Position): Position {
  return { col: Math.sign(to.col - from.col), row: Math.sign(to.row - from.row) };
}

/** Losing `minLoss` figures breaks a regiment: it falls back one tile (`direction`) and is shaken for its army's
 *  next turn. With no room there (board edge, a full square, the enemy or the enemy's flag) it is cornered and loses one more figure
 *  instead. Elites, and musketeers garrisoning a farmhouse, hold their ground. All of this is deterministic. */
function breakRegiments(state: GameState, target: Position, damage: AttackResult['unitDamage'], minLoss: number,
  direction: (unit: Unit) => Position, garrison: boolean) {
  const unitDamage = [...damage];
  const retreats: Position[] = [];
  const retreatMoves: Array<{ unitId: string; to: Position }> = [];
  const cornered: string[] = [];
  let newState = state;
  for (const [index, hit] of unitDamage.entries()) {
    if (hit.destroyed || hit.damage < minLoss) continue;
    const unit = getSquare(newState, target)?.units.find(u => u.id === hit.unitId);
    if (!unit || isElite(unit) || (garrison && unit.type === 'infantry')) continue;
    const step = direction(unit);
    const to = { col: target.col + step.col, row: target.row + step.row };
    if (roomToGiveGround(newState, to, unit)) {
      newState = removeUnitFromSquare(newState, target, unit.id);
      newState = addUnitToSquare(newState, to, { ...marching(unit), hasMoved: true, movedSquares: 1, shaken: true });
      retreats.push(to);
      retreatMoves.push({ unitId: unit.id, to });
      continue;
    }
    // The wounded front figure falls; the survivors stand shaken.
    const hp = figureHp(unit), level = unit.level - 1;
    const remaining = level * hp;
    unitDamage[index] = { ...hit, damage: hit.damage + 1, healthDamage: hit.healthDamage + hit.remainingHealth - remaining,
      remainingHealth: remaining, wounds: 0, destroyed: level === 0 };
    newState = level > 0 ? { ...newState, grid: mapGrid(newState, (sq, c, r) => r === target.row && c === target.col
      ? { ...sq, units: sq.units.map(u => u.id === unit.id ? { ...marching(u), level, wounds: 0, shaken: true } : u) } : sq) }
      : removeUnitFromSquare(newState, target, unit.id);
    cornered.push(unit.id);
  }
  return { state: newState, unitDamage, retreats, retreatMoves, cornered };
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

  return overwatch(newState, unitIds, to);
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
    // A Stand to volley halts the advance the same way.
    if (checkWinCondition(moved) || overwatchVolley(moved)) return moved;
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
    units: sq.units.map(u => {
      if (u.owner !== player) return u;
      // A Stand to lapses as its army's next turn begins; musketeers that fired their volley have spent this turn.
      const ready = !u.volleyed;
      return { ...(({ alert: _, ...rest }) => rest)(withoutAdvance(u)), hasMoved: !ready, hasAttacked: !ready, movedSquares: 0 };
    }),
  }));
  return { ...state, grid };
}

/** Opening orders apply on each army's first OPENING_TURNS turns; both armies' nth turns share a turn number.
 *  Any reserve orders left come on top, counted last (see reserveLeft). */
export function ordersPerTurn(state: GameState, player: Player, turn = state.turnNumber): number {
  return DEFAULT_AP + (state.extraOrders?.[player] ?? 0) + (turn <= OPENING_TURNS ? state.openingOrders?.[player] ?? 0 : 0)
    + (state.reserveOrders?.[player] ?? 0);
}

/** Shaken regiments recover once their own turn has passed, and so do musketeers that sat it out after a Stand to volley;
 *  unused advances lapse. */
function recoverPlayerUnits(state: GameState, player: Player): GameState {
  const recovers = (u: Unit) => u.owner === player && (u.shaken || u.advance || u.volleyed);
  if (!state.grid.some(row => row.some(sq => sq.units.some(recovers)))) return state;
  const grid = mapGrid(state, (sq) => ({
    ...sq,
    units: sq.units.map(u => {
      if (!recovers(u)) return u;
      const { shaken: _, shakenNext, volleyed: __, ...rest } = withoutAdvance(u);
      // Broken by a Stand to volley in this same turn: still shaken for the army's next one.
      return shakenNext ? { ...rest, shaken: true } : rest;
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
  return {
    ...newState,
    ...reserveOrders,
    winner,
    currentPlayer: nextPlayer,
    actionPoints: orders,
    maxActionPoints: orders,
    selectedSquare: null,
    phase: winner ? 'game-over' : 'handoff',
    turnNumber: nextTurn,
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
      canAttack(state, u, from, target)) ?? [];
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
  const cover = TERRAIN_COVER[targetTerrain] ?? 0;
  const power = Math.max(MIN_POWER, Math.min(MAX_POWER, calculatePower(bonuses) + (exposedGuns ? ARTILLERY_VULNERABILITY_POWER : 0)) - cover);
  const terrainNotes: string[] = cover ? [`${targetTerrain === 'farmhouse' ? 'Farmhouse' : 'Woods'} cover: −${cover} damage per incoming shot.`] : [];
  if (targetTerrain === 'farmhouse') terrainNotes.push('Garrisoned musketeers never fall back from a farmhouse.');
  const pools: Array<{ unitId: string; type: Unit['type']; brave?: true; shots: number; power: number; distance: number; modifiers: string[] }> = [];
  for (const [key, units] of attackersBySquare) {
    const [col, row] = key.split(',').map(Number);
    const hill = getSquare(state, { col: col!, row: row! })?.terrain === 'hill';
    if (hill && units.some(u => u.type === 'artillery') && Math.abs(target.row - row!) < LONG_GUN_RANGE) terrainNotes.push(`Hill at ${String.fromCharCode(65 + col!)}${row! + 1}: field guns gain +${HILL_GUN_POWER} damage per shot.`);
    for (const unit of units) {
      const distance = Math.abs(target.row - row!);
      const modifiers: string[] = [];
      let unitPower = power;
      const longShot = unit.type === 'artillery' && !!state.openField && distance >= LONG_GUN_RANGE;
      if (longShot) {
        // Four tiles out (Open Field only) guns lob a flat few shots: no hill, square or rank bonus, so massed guns can't snipe home rows.
        unitPower = Math.max(MIN_POWER, getArtilleryPower(distance, !!state.openField) - cover);
        modifiers.push('long range: no bonuses');
      } else if (unit.type === 'artillery') {
        const canister = distance === 1 && !!state.canister?.includes(state.currentPlayer);
        unitPower = Math.max(MIN_POWER, Math.min(MAX_POWER, (canister ? CANISTER_POWER : getArtilleryPower(distance, !!state.openField)) + (hill ? HILL_GUN_POWER : 0) - cover));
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
        } else if (charging) modifiers.push(targetTerrain === 'farmhouse' ? 'farmhouse prevents charge bonus' : 'woods prevent charge bonus');
        if (square) { unitPower = Math.max(MIN_POWER, unitPower - SQUARE_CAVALRY_COVER); modifiers.push(`square −${SQUARE_CAVALRY_COVER}`); }
      } else if (unit.type === 'warriors') {
        // Warriors strike hardest from cover and struggle against volleys in the open.
        const ambush = getSquare(state, { col: col!, row: row! })?.terrain === 'woods';
        unitPower = Math.max(MIN_POWER, Math.min(MAX_POWER, unitPower + (ambush ? AMBUSH_POWER : -OPEN_GROUND_PENALTY)));
        modifiers.push(ambush ? `ambush +${AMBUSH_POWER}` : `open ground −${OPEN_GROUND_PENALTY}`);
      }
      const wet = wetPowder(state, unit);
      if (wet) {
        unitPower = Math.max(MIN_POWER, unitPower - wet);
        modifiers.push(`rain −${wet}`);
      }
      if (cover) modifiers.push(`${targetTerrain} −${cover}`);
      if (exposedGuns && unit.type !== 'artillery') modifiers.push('exposed guns +4');
      const training = longShot ? 0 : troopPowerBonus(unit);
      if (training) {
        unitPower += training;
        modifiers.push(`rank & upgrades +${training}`);
      }
      pools.push({ unitId: unit.id, type: unit.type, ...isBrave(unit) ? { brave: true as const } : {}, distance, shots: unit.level, power: unitPower, modifiers });
    }
  }
  if (square && allAttackers.some(u => u.type === 'cavalry')) roleNotes.push(`Square formation: cavalry deal ${SQUARE_CAVALRY_COVER} less damage per rider.`);
  if (square && pools.some(p => p.modifiers.includes(`square +${SQUARE_GUN_POWER}`))) roleNotes.push(`Square formation: packed ranks take +${SQUARE_GUN_POWER} damage per gun.`);
  if (pools.some(p => p.modifiers.includes(`canister ${CANISTER_POWER}`))) roleNotes.push(`Canister shot: field guns deal ${CANISTER_POWER} damage per figure at range 1.`);
  if (pools.some(p => p.modifiers.includes('woods prevent charge bonus'))) roleNotes.push('Woods at either end prevent the cavalry charge bonus.');
  if (pools.some(p => p.modifiers.includes('farmhouse prevents charge bonus'))) roleNotes.push('Cavalry cannot charge into a farmhouse.');
  if (pools.some(p => p.modifiers.includes(`ambush +${AMBUSH_POWER}`))) roleNotes.push(`Ambush: warriors attacking from woods deal +${AMBUSH_POWER} damage per figure.`);
  if (pools.some(p => p.modifiers.includes(`rain −${RAIN_MUSKET_PENALTY}`))) roleNotes.push(`Rain: wet powder, musketeers deal ${RAIN_MUSKET_PENALTY} less damage per figure.`);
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

  // Losing two figures breaks formation; substantial gunfire lowers this to one (see breakRegiments). Broken
  // regiments fall back toward their own lines; on the Open Field they are driven directly away from the tile
  // that hit hardest, so a flank attack pushes them sideways.
  const heaviest = state.openField ? heaviestTile(state, plan) : null;
  const broken = breakRegiments(newState, target, unitDamage, plan.bombardment ? 1 : 2,
    unit => heaviest ? away(heaviest, target) : { col: 0, row: unit.owner === 1 ? -1 : 1 }, getSquare(state, target)?.terrain === 'farmhouse');
  newState = broken.state;
  const { retreats, retreatMoves, cornered } = broken;
  unitDamage.splice(0, unitDamage.length, ...broken.unitDamage);

  // The front regiment, if it holds unshaken and is not a gun, fires back at the attacking tile beside it with the most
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
  // Open Field: a regiment that holds against a cavalry charge is still driven back a tile, or shaken with no room.
  const shove = state.openField ? chargeShove(newState, target, plan) : null;
  if (shove) newState = shove.state;
  // Clearing the square lets the line troops that attacked it advance into it this turn.
  const advanceIds = getSquare(newState, target)?.units.length ? [] : allAttackers
    .filter(u => u.type !== 'artillery' && canEnterTerrain(newState, target, u) && plan.attackerSquares.some(p => Math.abs(p.col - target.col) + Math.abs(p.row - target.row) === 1 &&
      getSquare(newState, p)?.units.some(v => v.id === u.id)))
    .map(u => u.id);
  if (advanceIds.length) newState = { ...newState, grid: mapGrid(newState, sq => sq.units.some(u => advanceIds.includes(u.id))
    ? { ...sq, units: sq.units.map(u => advanceIds.includes(u.id) ? { ...u, advance: target } : u) } : sq) };

  return {
    state: { ...newState, actionPoints: state.actionPoints - 1 },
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
      ...shove ? { shove: shove.shove } : {},
      hasMelee: plan.lineShots > 0,
      hasArtillery: allAttackers.some(u => u.type === 'artillery'),
    },
  };
}

/** Return fire after an assault: the attacking tile next to the target that takes it, and the losses
 *  there. Null when the front regiment after the assault is shaken or a gun, or no attacker stands beside the tile. */
function returnFire(state: GameState, target: Position, attackerIds: string[], attackerSquares: Position[]) {
  // Guns cannot be turned and reloaded in time; regiments behind the front cannot fire through it.
  const shooter = returnFireShooter(getSquare(state, target)?.units.filter(u => u.owner !== state.currentPlayer) ?? []);
  if (!shooter) return null;
  const exposed = (from: Position) => getSquare(state, from)?.units.filter(u => attackerIds.includes(u.id)) ?? [];
  const from = attackerSquares.filter(p => distance(p, target) === 1 && exposed(p).length)
    // Ties go to the first tile in grid order, so the outcome never depends on the order regiments were picked.
    .reduce<Position | null>((best, p) => !best || figures(exposed(p)) > figures(exposed(best))
      || (figures(exposed(p)) === figures(exposed(best)) && (p.row - best.row || p.col - best.col) < 0) ? p : best, null);
  if (!from) return null;
  const cover = TERRAIN_COVER[getSquare(state, from)?.terrain ?? 'plain'] ?? 0;
  const points = shooter.level * Math.max(MIN_POWER, RETURN_FIRE_POWER + troopPowerBonus(shooter) - wetPowder(state, shooter) - cover);
  return { from, damage: distributeDamage(points, exposed(from)) };
}
const figures = (units: Unit[]) => units.reduce((n, u) => n + u.level, 0);

type AttackPlan = ReturnType<typeof previewAttack>;

/** The attacking tile with the most figures in the assault (the first in grid order on a tie): breaks drive regiments away from it. */
function heaviestTile(state: GameState, plan: AttackPlan, ids = plan.allAttackers.map(u => u.id)): Position | null {
  const weight = (p: Position) => figures(getSquare(state, p)?.units.filter(u => ids.includes(u.id)) ?? []);
  return plan.attackerSquares.filter(p => weight(p) > 0).reduce<Position | null>((best, p) => !best || weight(p) > weight(best)
    || (weight(p) === weight(best) && (p.row - best.row || p.col - best.col) < 0) ? p : best, null);
}

/** Open Field: when riders charge with the charge bonus, the regiment left at the front of the tile is driven one
 *  tile on, away from the heaviest charge; with no room it is shaken instead. Squares, farmhouse garrisons, Elites,
 *  guns and regiments already broken stand firm. */
function chargeShove(state: GameState, target: Position, plan: AttackPlan) {
  const riders = plan.pools.filter(p => p.modifiers.includes('charge +6')).map(p => p.unitId);
  const from = riders.length ? heaviestTile(state, plan, riders) : null;
  const front = defenceOrder(getSquare(state, target)?.units.filter(u => u.owner !== state.currentPlayer) ?? [])[0];
  if (!from || !front || front.shaken || front.square || front.type === 'artillery' || isElite(front)
      || (getSquare(state, target)?.terrain === 'farmhouse' && front.type === 'infantry')) return null;
  const step = away(from, target), to = { col: target.col + step.col, row: target.row + step.row };
  if (roomToGiveGround(state, to, front)) {
    const moved = addUnitToSquare(removeUnitFromSquare(state, target, front.id), to, marching(front));
    return { state: moved, shove: { unitId: front.id, to } };
  }
  return { state: { ...state, grid: mapGrid(state, (sq, c, r) => r === target.row && c === target.col
    ? { ...sq, units: sq.units.map(u => u.id === front.id ? { ...u, shaken: true } : u) } : sq) }, shove: { unitId: front.id } };
}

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

/** Check flag capture first, then army elimination: an army with nothing but guns left, on the board or in
 *  reserve, has lost. Guns can't take ground or the flag, so they alone cannot hold the field. */
export function checkWinCondition(state: GameState): Player | null {
  // A breakthrough onto the central enemy home square captures the standard.
  for (const player of [1, 2] as const) {
    if (getSquare(state, flagSquare(state, player === 1 ? 2 : 1))?.units.some(u => u.owner === player)) return player;
  }
  const fights = (player: Player) => getReserve(state, player).some(u => u.type !== 'artillery')
    || state.grid.some(row => row.some(sq => sq.units.some(u => u.owner === player && u.type !== 'artillery')));
  if (!fights(2)) return 1;
  if (!fights(1)) return 2;
  return null;
}
