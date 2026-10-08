import { GRID_COLS, GRID_ROWS, type GameState, type GridRow, type Square } from './types';

export type Terrain = NonNullable<Square['terrain']>;
/** Terrain by [row][col]; row 0 is blue's home row. */
export type TerrainMap = readonly (readonly Terrain[])[];

/** The classic field: online and ranked battles keep it, so both sides can verify the start. */
export const CLASSIC_TERRAIN: TerrainMap = [
  ['plain', 'plain', 'hill'],
  ['woods', 'plain', 'plain'],
  ['plain', 'plain', 'woods'],
  ['hill', 'plain', 'plain'],
];

/** Plain fields stay as common as one or two features; three or more are rare. */
const FEATURE_WEIGHTS = [3, 3, 3, 1, 0.5];

function weightedCount(weights: readonly number[], random: () => number): number {
  let roll = random() * weights.reduce((sum, weight) => sum + weight, 0);
  for (const [count, weight] of weights.entries()) if ((roll -= weight) < 0) return count;
  return weights.length - 1;
}

/** Share of midfield features that are farmhouses; woods and hills stay far more common. */
const FARMHOUSE_CHANCE = 0.2;

/** Field guns never leave their home row, so hills only appear where artillery can stand on them.
 *  Farmhouses stay in the midfield, clear of deployment and the standards. */
function feature(row: number, random: () => number): Terrain {
  if (row === 0 || row === GRID_ROWS - 1) return random() < 0.5 ? 'hill' : 'woods';
  return random() < FARMHOUSE_CHANCE ? 'farmhouse' : 'woods';
}

/** Symmetric fields mirror each feature by rotation, so each army faces the same ground.
 *  Feature counts are per half: 0–2 equally often, 3 rarely. */
export function randomTerrain(options: { symmetric: boolean }, random: () => number = Math.random): TerrainMap {
  const map: Terrain[][] = Array.from({ length: GRID_ROWS }, () => Array<Terrain>(GRID_COLS).fill('plain'));
  const rows = options.symmetric ? GRID_ROWS / 2 : GRID_ROWS;
  const squares = Array.from({ length: rows * GRID_COLS }, (_, i) => ({ row: Math.floor(i / GRID_COLS), col: i % GRID_COLS }));
  const count = weightedCount(options.symmetric ? FEATURE_WEIGHTS.slice(0, 4) : FEATURE_WEIGHTS, random);
  for (let placed = 0; placed < count; placed++) {
    const { row, col } = squares.splice(Math.floor(random() * squares.length), 1)[0]!;
    const terrain = feature(row, random);
    map[row]![col] = terrain;
    if (options.symmetric) map[GRID_ROWS - 1 - row]![GRID_COLS - 1 - col] = terrain;
  }
  return map;
}

/** Frontier ground for the Native War Party: farmhouses give way to forest, and two more midfield
 *  squares are wooded where the field had none. Not mirrored: Horde battles are not symmetric. */
export function frontierTerrain(random: () => number = Math.random): TerrainMap {
  const map = randomTerrain({ symmetric: false }, random).map(row => row.map(t => t === 'farmhouse' ? 'woods' : t));
  const open = map.flatMap((row, r) => row.map((t, col) => ({ row: r, col, t })))
    .filter(({ row, t }) => row > 0 && row < GRID_ROWS - 1 && t === 'plain');
  for (let added = 0; added < 2 && open.length; added++) {
    const { row, col } = open.splice(Math.floor(random() * open.length), 1)[0]!;
    map[row]![col] = 'woods';
  }
  return map;
}

export function withTerrain(state: GameState, terrain: TerrainMap): GameState {
  return { ...state, grid: state.grid.map((row, r) => row.map((sq, c) => ({ ...sq, terrain: terrain[r]![c]! }))) as unknown as GridRow[] };
}

export function terrainOf(state: GameState): TerrainMap {
  return state.grid.map(row => row.map(sq => sq.terrain ?? 'plain'));
}
