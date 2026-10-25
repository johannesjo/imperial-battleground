import { GRID_COLS, GRID_ROWS, OPEN_FIELD_COLS, OPEN_FIELD_ROWS, type GameState, type GridRow, type Square } from './types';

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

/** Open Field: features per half of the 4×5 board, from none to five; two to four are most common. */
const OPEN_FIELD_WEIGHTS = [0.5, 1, 3, 3, 2, 0.5];

/** Open Field ground: always rotationally symmetric, so each army faces the same field. Home rows get hills or
 *  woods, the three midfield rows woods and farmhouses. On a board with a centre tile, its own mirror image, that tile
 *  is sometimes a farmhouse. */
export function openFieldTerrain(random: () => number = Math.random): TerrainMap {
  const rows = OPEN_FIELD_ROWS, cols = OPEN_FIELD_COLS;
  const map: Terrain[][] = Array.from({ length: rows }, () => Array<Terrain>(cols).fill('plain'));
  // The tiles before the centre, in reading order; each one's mirror lies after it.
  const half = Math.floor(rows * cols / 2);
  const squares = Array.from({ length: half }, (_, i) => ({ row: Math.floor(i / cols), col: i % cols }));
  const count = weightedCount(OPEN_FIELD_WEIGHTS, random);
  for (let placed = 0; placed < count; placed++) {
    const { row, col } = squares.splice(Math.floor(random() * squares.length), 1)[0]!;
    const terrain: Terrain = row === 0 ? (random() < 0.5 ? 'hill' : 'woods') : random() < FARMHOUSE_CHANCE ? 'farmhouse' : 'woods';
    map[row]![col] = terrain;
    map[rows - 1 - row]![cols - 1 - col] = terrain;
  }
  if (random() < 0.25 && rows % 2 && cols % 2) map[Math.floor(rows / 2)]![Math.floor(cols / 2)] = 'farmhouse';
  return map;
}

/** Midfield flank squares wooded on frontier ground, in order of preference: classic 3×4, then the Open Field's 4×5. */
const FRONTIER_WOODS = [[1, 0], [2, 2], [1, 2], [2, 0]] as const;
const OPEN_FIELD_FRONTIER_WOODS = [[1, 0], [3, 3], [2, 0], [2, 3], [1, 3], [3, 0]] as const;

/** Frontier ground for the Native War Party: farmhouses give way to forest, and two more midfield
 *  flank squares are wooded (three on the Open Field). Derived from the drawn ground without further random draws, so seeded
 *  daily runs draw everything after it exactly as for any other army. */
export function frontierTerrain(terrain: TerrainMap): TerrainMap {
  const map = terrain.map(row => row.map(t => t === 'farmhouse' ? 'woods' : t));
  const open = terrain.length === OPEN_FIELD_ROWS;
  for (const [row, col] of (open ? OPEN_FIELD_FRONTIER_WOODS : FRONTIER_WOODS).filter(([row, col]) => map[row]![col] === 'plain').slice(0, open ? 3 : 2)) map[row]![col] = 'woods';
  return map;
}

export function withTerrain(state: GameState, terrain: TerrainMap): GameState {
  return { ...state, grid: state.grid.map((row, r) => row.map((sq, c) => ({ ...sq, terrain: terrain[r]![c]! }))) as unknown as GridRow[] };
}

export function terrainOf(state: GameState): TerrainMap {
  return state.grid.map(row => row.map(sq => sq.terrain ?? 'plain'));
}
