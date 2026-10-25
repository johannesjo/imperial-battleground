import { boardCols, createBattleState, createInitialState, getHomeRow, getReserve, getSquare } from './game-state';
import { RULES_VERSION } from './types';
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
/** Every battle starts here. Red moves second, so a scenario may give it reserve orders; Horde and the
 *  Campaign build their own scenarios without them. */
export function createDeploymentState(scenario: Scenario, openField = false): GameState {
  // The Open Field starts with both armies in reserve, to deploy along the wider home rows.
  let state: GameState = { ...openField ? createInitialState(scenario, true) : createBattleState(scenario), phase: 'deployment', deploymentReady: [], rules: RULES_VERSION,
    ...scenario.reserveOrders ? { reserveOrders: { 2: scenario.reserveOrders } } : {} };
  state = resetDeployment(state);
  state = resetDeployment({ ...state, currentPlayer: 2 });
  return { ...state, currentPlayer: 1 };
}
export function placeDeployment(state: GameState, id: string, to: Position): GameState {
  if (!editable(state) || to.row !== getHomeRow(state.currentPlayer, state)) return state;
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
/** On the Open Field Red deploys after Blue and sees Blue's placed troops, offsetting Blue's first move.
 *  Blue's reserve stays concealed. */
export function seesEnemyFormation(state: GameState): boolean {
  return !!state.openField && state.phase === 'deployment' && state.currentPlayer === 2 && !!state.deploymentReady?.includes(1);
}
/** Own troops and the terrain shape this formation; the opponent's only when seesEnemyFormation allows it. */
export function quickDeployment(state: GameState): GameState {
  if (!editable(state)) return state;
  let next = resetDeployment(state);
  const troops = army(next), queues = ['infantry', 'cavalry', 'artillery', 'warriors'].map(type => troops.filter(u => u.type === type));
  const row = getHomeRow(state.currentPlayer, state);
  const hill = (col: number) => getSquare(state, { col, row })?.terrain === 'hill';
  const woods = (col: number) => getSquare(state, { col, row })?.terrain === 'woods';
  const cols = boardCols(state);
  // Facing a revealed formation: guns cover the columns enemy troops will march down, riders avoid musketeers
  // that can form square, musketeers avoid the enemy guns' columns. Stable sorts keep the usual order on ties.
  const seen = seesEnemyFormation(state);
  const enemies = (col: number, type?: Unit['type']) => seen ? state.grid.flat().filter(sq => sq.position.col === col)
    .flatMap(sq => sq.units).filter(u => u.owner !== state.currentPlayer && (type ? u.type === type : u.type !== 'artillery')).length : 0;
  // Musketeers hold the flag's column, riders the flanks, guns beside the flag. The Open Field's wider rows spread them out.
  const columns = cols === 3 ? [[1, 0, 2], [0, 2, 1], [2, 1, 0]] : [[2, 1, 3, 0], [0, 3, 1, 2], [1, 3, 2, 0]];
  for (let rank = 0; rank < 3; rank++) for (const [type, queue] of queues.entries()) {
    const unit = queue[rank];
    if (!unit) continue;
    const preferred = columns[type === 3 ? 0 : type]!.map(col => state.currentPlayer === 1 ? col : cols - 1 - col);
    // Guns take the home-row hills first, warriors the woods.
    if (type === 2) preferred.sort((a, b) => enemies(b) - enemies(a) || Number(hill(b)) - Number(hill(a)));
    if (type === 1) preferred.sort((a, b) => enemies(a, 'infantry') - enemies(b, 'infantry'));
    if (type === 0) preferred.sort((a, b) => enemies(a, 'artillery') - enemies(b, 'artillery'));
    if (type === 3) preferred.sort((a, b) => Number(woods(b)) - Number(woods(a)));
    for (let offset = 0; offset < cols; offset++) {
      const col = preferred[(rank + offset) % cols]!;
      const placed = placeDeployment(next, unit.id, { col, row });
      if (placed !== next) { next = placed; break; }
    }
  }
  // Fill spare capacity if one troop type makes up most of the army. Only the Open Field mirrors this order for Red:
  // classic formations, daily runs included, stay as they always were.
  const spare = cols === 3 || next.currentPlayer === 1 ? columns[0]! : columns[0]!.map(col => cols - 1 - col);
  for (const unit of getReserve(next, next.currentPlayer)) for (const col of spare) {
    const placed = placeDeployment(next, unit.id, { col, row: getHomeRow(next.currentPlayer, next) });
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
/** Solo on the Open Field: once Blue is ready the computer deploys Red. `counter` lets its quick formation
 *  answer Blue's revealed line; without it Red sets up as if both were hidden. */
export function deployComputerSecond(state: GameState, counter = true): GameState {
  const red: GameState = { ...state, phase: 'deployment' };
  const placed = quickDeployment(counter ? red : { ...red, deploymentReady: [] });
  return readyDeployment({ ...placed, deploymentReady: red.deploymentReady });
}
/** A private setup view: committed enemy troops and reserve choices stay concealed. */
export function deploymentView(state: GameState): GameState {
  if (state.phase !== 'deployment') return state;
  const revealed = seesEnemyFormation(state);
  return { ...state, [state.currentPlayer === 1 ? 'p2Reserve' : 'p1Reserve']: [],
    grid: state.grid.map(row => row.map(sq => ({ ...sq, units: sq.units.filter(u => revealed || u.owner === state.currentPlayer) })) as unknown as GridRow) };
}
