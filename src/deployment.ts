import { createBattleState, getHomeRow, getReserve, getSquare } from './game-state';
import { RESERVE_ORDERS, RULES_VERSION } from './types';
import type { GameState, GridRow, Player, Position, Scenario, Unit } from './types';

function editable(state: GameState): boolean {
  return state.phase === 'deployment' && !state.deploymentReady?.includes(state.currentPlayer);
}
function army(state: GameState): Unit[] {
  return [...getReserve(state, state.currentPlayer), ...state.grid.flat().flatMap(sq => sq.units).filter(u => u.owner === state.currentPlayer)]
    .sort((a, b) => b.level - a.level || a.id.localeCompare(b.id));
}
function updateFormation(state: GameState, reserves: Unit[], place: (units: Unit[], pos: Position) => Unit[]): GameState {
  return { ...state, [state.currentPlayer === 1 ? 'p1Reserve' : 'p2Reserve']: reserves,
    grid: state.grid.map(row => row.map(sq => ({ ...sq, units: place(sq.units, sq.position) })) as unknown as GridRow) };
}

export function resetDeployment(state: GameState): GameState {
  if (!editable(state)) return state;
  return updateFormation(state, army(state), units => units.filter(u => u.owner !== state.currentPlayer));
}
/** Every battle starts here. Red moves second, so scenario battles give it RESERVE_ORDERS; Horde and the
 *  Campaign set their own odds and leave them out (`reserve: false`). */
export function createDeploymentState(scenario: Scenario, options: { reserve?: boolean } = {}): GameState {
  let state: GameState = { ...createBattleState(scenario), phase: 'deployment', deploymentReady: [], rules: RULES_VERSION,
    ...options.reserve === false ? {} : { reserveOrders: { 2: RESERVE_ORDERS } } };
  state = resetDeployment(state);
  state = resetDeployment({ ...state, currentPlayer: 2 });
  return { ...state, currentPlayer: 1 };
}
export function placeDeployment(state: GameState, id: string, to: Position): GameState {
  if (!editable(state) || to.row !== getHomeRow(state.currentPlayer)) return state;
  const target = getSquare(state, to), unit = army(state).find(u => u.id === id);
  if (!unit || !target || target.units.length >= 3 || target.units.some(u => u.owner !== unit.owner || u.id === id)) return state;
  return updateFormation(state, getReserve(state, state.currentPlayer).filter(u => u.id !== id), (units, pos) => {
    const remaining = units.filter(u => u.id !== id);
    return pos.col === to.col && pos.row === to.row ? [...remaining, { ...unit, hasMoved: false, hasAttacked: false, movedSquares: 0 }] : remaining;
  });
}
/** Place several regiments on one tile in order; those that no longer fit stay in reserve. */
export function placeDeployments(state: GameState, ids: string[], to: Position): GameState {
  return ids.reduce((next, id) => placeDeployment(next, id, to), state);
}
export function returnToReserve(state: GameState, id: string): GameState {
  if (!editable(state)) return state;
  const unit = state.grid.flat().flatMap(sq => sq.units).find(u => u.id === id && u.owner === state.currentPlayer);
  return unit ? updateFormation(state, [...getReserve(state, state.currentPlayer), unit], units => units.filter(u => u.id !== id)) : state;
}
/** Only own troops and the terrain influence this formation; never inspect the opponent. */
export function quickDeployment(state: GameState): GameState {
  if (!editable(state)) return state;
  let next = resetDeployment(state);
  const troops = army(next), queues = ['infantry', 'cavalry', 'artillery', 'warriors'].map(type => troops.filter(u => u.type === type));
  const row = getHomeRow(state.currentPlayer);
  const hill = (col: number) => getSquare(state, { col, row })?.terrain === 'hill';
  const woods = (col: number) => getSquare(state, { col, row })?.terrain === 'woods';
  for (let rank = 0; rank < 3; rank++) for (const [type, queue] of queues.entries()) {
    const unit = queue[rank];
    if (!unit) continue;
    const preferred = (type === 0 || type === 3 ? [1, 0, 2] : type === 1 ? [0, 2, 1] : [2, 1, 0]).map(col => state.currentPlayer === 1 ? col : 2 - col);
    // Guns take the home-row hills first, warriors the woods.
    if (type === 2) preferred.sort((a, b) => Number(hill(b)) - Number(hill(a)));
    if (type === 3) preferred.sort((a, b) => Number(woods(b)) - Number(woods(a)));
    for (let offset = 0; offset < 3; offset++) {
      const col = preferred[(rank + offset) % 3]!;
      const placed = placeDeployment(next, unit.id, { col, row });
      if (placed !== next) { next = placed; break; }
    }
  }
  // Fill spare capacity if one troop type makes up most of the army.
  for (const unit of getReserve(next, next.currentPlayer)) for (const col of [1, 0, 2]) {
    const placed = placeDeployment(next, unit.id, { col, row: getHomeRow(next.currentPlayer) });
    if (placed !== next) { next = placed; break; }
  }
  return next;
}
export function canReadyDeployment(state: GameState): boolean {
  return editable(state) && state.grid.flat().some(sq => sq.units.some(u => u.owner === state.currentPlayer));
}
export function readyDeployment(state: GameState): GameState {
  if (!canReadyDeployment(state)) return state;
  const ready: Player[] = [...state.deploymentReady ?? [], state.currentPlayer];
  return { ...state, deploymentReady: ready, selectedSquare: null, currentPlayer: ready.length === 2 ? 1 : state.currentPlayer === 1 ? 2 : 1,
    phase: ready.length === 2 ? 'handoff' : 'deployment-handoff' };
}
/** A private setup view: committed enemy troops and reserve choices stay concealed. */
export function deploymentView(state: GameState): GameState {
  if (state.phase !== 'deployment') return state;
  return { ...state, [state.currentPlayer === 1 ? 'p2Reserve' : 'p1Reserve']: [],
    grid: state.grid.map(row => row.map(sq => ({ ...sq, units: sq.units.filter(u => u.owner === state.currentPlayer) })) as unknown as GridRow) };
}
