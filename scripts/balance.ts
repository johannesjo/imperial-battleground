/**
 * Measures how much moving first is worth in each scenario, by playing the computer against itself.
 * Battles start the way real ones do: both armies deploy blind on their home row, in random legal
 * formations (or the computer's quick deployment), on the classic field (online and ranked) or on random
 * symmetric ground (local play). Each seed is played twice, once with each army moving first, so terrain
 * and formations are paired. Quick deployment and the classic field barely vary, so battles repeat
 * themselves: keep random formations for a meaningful margin.
 *
 *   bun scripts/balance.ts [--games 100] [--difficulty veteran] [--terrain classic|random]
 *                          [--formations random|quick] [--scenario 0]
 *
 * A fair scenario has the first mover winning about half the decided battles. With 100 battles per
 * side the margin is roughly ±7 points, so treat smaller differences as noise.
 */
import { checkWinCondition, confirmHandoff, endTurn } from '../src/actions';
import { computerStep, type AIDifficulty } from '../src/ai';
import { createDeploymentState, placeDeployment, quickDeployment, readyDeployment } from '../src/deployment';
import { getHomeRow, getReserve } from '../src/game-state';
import { CLASSIC_TERRAIN, randomTerrain, withTerrain } from '../src/terrain';
import { SCENARIOS, type GameState, type Player } from '../src/types';

const arg = (name: string, fallback: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1]! : fallback;
};
const games = Number(arg('games', '100'));
const difficulty = arg('difficulty', 'veteran') as AIDifficulty;
const terrainMode = arg('terrain', 'classic');
const only = arg('scenario', '');
const formations = arg('formations', 'random');
const MAX_TURNS = 30;

/** mulberry32: neighbouring seeds give unrelated streams from the first draw on. */
function seeded(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Fisher-Yates: every order equally likely. */
function shuffled<T>(items: readonly T[], random: () => number): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

/** A random legal home-row formation, so battles differ the way players' formations do. Regiments
 *  that find no room stay in reserve. */
function randomDeployment(state: GameState, random: () => number): GameState {
  const row = getHomeRow(state.currentPlayer);
  for (const unit of shuffled(getReserve(state, state.currentPlayer), random)) {
    for (const col of shuffled([0, 1, 2], random)) {
      const placed = placeDeployment(state, unit.id, { col, row });
      if (placed !== state) { state = placed; break; }
    }
  }
  return state;
}

/** Deploys both armies and hands the first move to `first`. */
function opening(scenario: number, seed: number, first: Player): GameState {
  const terrain = terrainMode === 'random' ? randomTerrain({ symmetric: true }, seeded(seed)) : CLASSIC_TERRAIN;
  const random = seeded(seed * 31 + 17);
  const deploy = (s: GameState) => readyDeployment(formations === 'quick' ? quickDeployment(s) : randomDeployment(s, random));
  let state = withTerrain(createDeploymentState(SCENARIOS[scenario]!), terrain);
  state = deploy(state);
  // Past the handoff screen, Red deploys in turn.
  state = deploy({ ...state, phase: 'deployment' });
  if (first === 1) return confirmHandoff(state);
  // Real battles always open with Blue; to let Red move first, the reserve orders go to Blue instead. The
  // first mover never holds a reserve, so Blue's opening orders already suit Red.
  const reserve = state.reserveOrders?.[2];
  return { ...confirmHandoff(state), currentPlayer: 2, ...reserve !== undefined ? { reserveOrders: { 1: reserve } } : {} };
}

/** Plays to the end. `turns` counts the first mover's turns, so both sides get MAX_TURNS each. */
function play(state: GameState, random: () => number): { winner: Player | null; turns: number; flag: boolean } {
  const first = state.currentPlayer;
  let turns = 1;
  for (let steps = 0, inTurn = 0; steps < 4000; steps++) {
    const winner = state.winner ?? checkWinCondition(state);
    if (winner || turns > MAX_TURNS) {
      // The standard is taken when the winner holds the enemy's central home square while the enemy still stands.
      const loserStands = state.grid.flat().some(sq => sq.units.some(u => u.owner !== winner)) || (winner === 1 ? state.p2Reserve : state.p1Reserve).length > 0;
      const flag = !!winner && loserStands && !!state.grid[winner === 1 ? 3 : 0]![1]!.units.some(u => u.owner === winner);
      return { winner, turns, flag };
    }
    if (state.phase === 'handoff') {
      state = confirmHandoff(state);
      if (state.currentPlayer === first) turns++;
      inTurn = 0;
      continue;
    }
    const next = inTurn++ < 40 ? computerStep(state, difficulty, random) : null;
    if (next) state = next.state;
    else { state = endTurn(state); inTurn = 0; }
  }
  return { winner: null, turns, flag: false };
}

console.log(`${games} battles per side · ${difficulty} · ${terrainMode} terrain · ${formations} formations`);
for (const [index, scenario] of SCENARIOS.entries()) {
  if (only && Number(only) !== index) continue;
  let firstWins = 0, decided = 0, flags = 0, stalled = 0;
  const turns: number[] = [];
  for (let game = 0; game < games; game++) {
    for (const first of [1, 2] as const) {
      const result = play(opening(index, 1000 + game, first), seeded(7919 * (game + 1) + first));
      if (!result.winner) { stalled++; continue; }
      decided++;
      if (result.winner === first) firstWins++;
      if (result.flag) flags++;
      turns.push(result.turns);
    }
  }
  turns.sort((a, b) => a - b);
  const rate = decided ? 100 * firstWins / decided : 0;
  const margin = decided ? 100 / Math.sqrt(decided) : 0;
  console.log(`${scenario.name.padEnd(14)} first mover wins ${rate.toFixed(0).padStart(3)}% ±${margin.toFixed(0)}`
    + ` · flag ${Math.round(100 * flags / Math.max(1, decided))}% · median turn ${turns[turns.length >> 1] ?? '-'}`
    + (stalled ? ` · ${stalled} undecided` : ''));
}
