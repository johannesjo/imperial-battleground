/**
 * Measures how much moving first is worth in each scenario, by playing the computer against itself.
 * Battles start the way real ones do: both armies deploy blind on their home row (quick deployment),
 * on the classic field (online and ranked) or on random symmetric ground (local play). Each battle is
 * played twice per seed, once with each army moving first, so terrain and deployment are paired.
 *
 *   bun scripts/balance.ts [--games 100] [--difficulty veteran] [--terrain classic|random] [--scenario 0]
 *
 * A fair scenario has the first mover winning about half the decided battles. With 100 battles per
 * side the margin is roughly ±7 points, so treat smaller differences as noise.
 */
import { checkWinCondition, confirmHandoff, endTurn } from '../src/actions';
import { computerStep, type AIDifficulty } from '../src/ai';
import { createDeploymentState, quickDeployment, readyDeployment } from '../src/deployment';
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
const MAX_TURNS = 30;

function seeded(seed: number): () => number {
  let s = seed % 2147483647 || 1;
  return () => (s = (s * 16807) % 2147483647) / 2147483647;
}

/** Deploys both armies and hands the first move to `first`. */
function opening(scenario: number, seed: number, first: Player): GameState {
  const terrain = terrainMode === 'random' ? randomTerrain({ symmetric: true }, seeded(seed)) : CLASSIC_TERRAIN;
  let state = withTerrain(createDeploymentState(SCENARIOS[scenario]!), terrain);
  state = readyDeployment(quickDeployment(state));
  state = readyDeployment(quickDeployment(state));
  return { ...confirmHandoff(state), currentPlayer: first };
}

function play(state: GameState, random: () => number): { winner: Player | null; turns: number; flag: boolean } {
  for (let steps = 0, inTurn = 0; steps < 4000; steps++) {
    const winner = state.winner ?? checkWinCondition(state);
    if (winner || state.turnNumber > MAX_TURNS) {
      const flag = !!winner && !!state.grid[winner === 1 ? 3 : 0]![1]!.units.some(u => u.owner === winner);
      return { winner, turns: state.turnNumber, flag };
    }
    if (state.phase === 'handoff') { state = confirmHandoff(state); inTurn = 0; continue; }
    const next = inTurn++ < 40 ? computerStep(state, difficulty, random) : null;
    if (next) state = next.state;
    else { state = endTurn(state); inTurn = 0; }
  }
  return { winner: null, turns: state.turnNumber, flag: false };
}

console.log(`${games} battles per side · ${difficulty} · ${terrainMode} terrain`);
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
