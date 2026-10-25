// src/game-state.ts
import type { GameState, GridRow, Player, Square, Unit, UnitType, Position, Scenario } from './types';
import { DEFAULT_AP, GRID_COLS, GRID_ROWS, OPEN_FIELD_COLS, OPEN_FIELD_ROWS } from './types';

let nextId = 0;

export function createUnit(type: UnitType, owner: Player, level: number): Unit {
  return {
    id: `${owner}-${type}-${++nextId}`,
    type,
    owner,
    level,
    hasMoved: false,
    hasAttacked: false,
    movedSquares: 0,
  };
}

/** Restored Horde regiments keep their identities; new recruits must not reuse their ids. */
export function reserveUnitIds(units: readonly Unit[]): void {
  for (const unit of units) {
    const suffix = Number(unit.id.split('-').at(-1));
    if (Number.isSafeInteger(suffix) && suffix > nextId) nextId = suffix;
  }
}

function createSquare(col: number, row: number): Square {
  return { position: { col, row }, units: [] };
}

function createGrid(cols = GRID_COLS, rows = GRID_ROWS): readonly GridRow[] {
  return Array.from({ length: rows }, (_, r) => Array.from({ length: cols }, (_, c) => createSquare(c, r)));
}

/** The board's size: 3 columns by 4 rows, or 4 by 5 on the Open Field. */
type Board = Pick<GameState, 'grid'>;
export const boardCols = (state: Board): number => state.grid[0]?.length ?? GRID_COLS;
export const boardRows = (state: Board): number => state.grid.length || GRID_ROWS;
/** The standard stands in the middle of each home row. With an even number of columns Red's sits one to the other side,
 *  so the flags mirror each other through the board's centre like the Open Field's terrain. */
export const flagColOf = (cols: number, player: Player): number => player === 1 ? Math.floor(cols / 2) : cols - 1 - Math.floor(cols / 2);
export const flagCol = (state: Board, player: Player): number => flagColOf(boardCols(state), player);
export const flagSquare = (state: Board, player: Player): Position => ({ col: flagCol(state, player), row: getHomeRow(player, state) });
export const inBounds = (state: Board, pos: Position): boolean =>
  pos.col >= 0 && pos.row >= 0 && pos.col < boardCols(state) && pos.row < boardRows(state);

function createArmy(owner: Player, config?: Scenario['army']): Unit[] {
  if (config) {
    return config.map(({ type, level }) => createUnit(type, owner, level));
  }
  return [
    createUnit('infantry', owner, 3),
    createUnit('infantry', owner, 2),
    createUnit('infantry', owner, 2),
    createUnit('cavalry', owner, 3),
    createUnit('cavalry', owner, 2),
    createUnit('artillery', owner, 3),
    createUnit('artillery', owner, 2),
  ];
}

export function createInitialState(scenario?: Scenario, openField = false): GameState {
  return {
    grid: openField ? createGrid(OPEN_FIELD_COLS, OPEN_FIELD_ROWS) : createGrid(),
    ...openField ? { openField: true as const } : {},
    p1Reserve: scenario ? createArmy(1, scenario.army) : [],
    p2Reserve: scenario ? createArmy(2, scenario.army) : [],
    currentPlayer: 1,
    actionPoints: DEFAULT_AP,
    maxActionPoints: DEFAULT_AP,
    selectedSquare: null,
    phase: scenario ? 'playing' : 'scenario-select',
    turnNumber: 1,
    winner: null,
    combatLog: [],
  };
}

/** Reserve orders still unspent this turn: the regular orders go first, so they are the last ones left. */
export function reserveLeft(state: GameState): number {
  return Math.min(state.reserveOrders?.[state.currentPlayer] ?? 0, state.actionPoints);
}

/** The army on turn's attack orders left, split into this turn's regular ones and its reserve. */
export function ordersLeft(state: GameState): { regular: number; reserve: number } {
  const reserve = reserveLeft(state);
  return { regular: state.actionPoints - reserve, reserve };
}

/** "2 attack orders", or "1 attack order + 2 reserve orders" while reserve orders are left. */
export function ordersText(state: GameState): string {
  const { regular, reserve } = ordersLeft(state);
  return `${regular} attack order${regular === 1 ? '' : 's'}${reserve ? ` + ${reserve} reserve order${reserve === 1 ? '' : 's'}` : ''}`;
}

export function getSquare(state: GameState, pos: Position): Square | undefined {
  const row = state.grid[pos.row];
  if (!row) return undefined;
  return row[pos.col];
}

export function getReserve(state: GameState, player: Player): Unit[] {
  return player === 1 ? state.p1Reserve : state.p2Reserve;
}

/** An army's regiments other than guns, on the board and in reserve: losing the last of them loses the battle. */
export function lineRegiments(state: GameState, player: Player): Unit[] {
  return [...state.grid.flat().flatMap(sq => sq.units), ...getReserve(state, player)].filter(u => u.owner === player && u.type !== 'artillery');
}

const TYPE_ORDER: Record<UnitType, number> = { infantry: 0, warriors: 1, cavalry: 2, artillery: 3 };

/** Reserves display grouped by type (musketeers, warriors, cavalry, guns), strongest first within each. */
export function sortedReserve(state: GameState, player: Player): Unit[] {
  return [...getReserve(state, player)].sort((a, b) => TYPE_ORDER[a.type] - TYPE_ORDER[b.type] || b.level - a.level || a.id.localeCompare(b.id));
}

/** Blue's home row is row 0; Red's is the far row of the board (row 3, or 4 on the Open Field). */
export function getHomeRow(player: Player, state?: Board): number {
  return player === 1 ? 0 : (state ? boardRows(state) : GRID_ROWS) - 1;
}

/** Deploy a mirrored formation, leaving larger armies with reinforcements. */
export function createBattleState(scenario: Scenario): GameState {
  let state = createInitialState(scenario);
  // Rotationally symmetric terrain keeps the two armies on equal footing.
  state = { ...state, grid: state.grid.map((row, r) => row.map((sq, c) => ({ ...sq,
    terrain: (r === 1 && c === 0) || (r === 2 && c === 2) ? 'woods'
      : (r === 0 && c === 2) || (r === 3 && c === 0) ? 'hill' : 'plain',
  })) as unknown as GridRow) };
  for (const player of [1, 2] as const) {
    const army = getReserve(state, player);
    const grandBattle = scenario.army.length > 7;
    const deployed = grandBattle
      ? army.filter((_, i) => [0, 1, 2, 5, 6, 7, 9, 10, 11].includes(i))
      : army.slice(0, 6);
    const columns = scenario.army.length === 3 ? [0, 2, 1] : [1, 0, 2, 0, 2, 1, 1, 0, 2];
    const positions = deployed.map((_, i) => ({
      col: player === 1 ? columns[i]! : 2 - columns[i]!,
      row: grandBattle && i < 2 ? (player === 1 ? 1 : 2) : getHomeRow(player),
    }));
    const grid = state.grid.map((row, r) => row.map((sq, c) => ({
      ...sq,
      units: [...sq.units, ...deployed.filter((_, i) => positions[i]!.col === c && positions[i]!.row === r)],
    })) as unknown as GridRow);
    state = { ...state, grid, [player === 1 ? 'p1Reserve' : 'p2Reserve']: army.filter(u => !deployed.includes(u)) };
  }
  return state;
}
