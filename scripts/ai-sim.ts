// AI vs AI battles on every scenario with seeded terrain, to compare rule changes:
// `bun scripts/ai-sim.ts [recruit|veteran|marshal] [games]`. Results are repeatable for the same rules and AI.
import { computerStep } from '../src/ai';
import { checkWinCondition, confirmHandoff, endTurn } from '../src/actions';
import { createDeploymentState, quickDeployment, readyDeployment } from '../src/deployment';
import { randomTerrain, withTerrain } from '../src/terrain';
import { seeded } from '../src/random';
import { SCENARIOS } from '../src/types';
import type { GameState } from '../src/types';

const level = (process.argv[2] ?? 'veteran') as 'recruit' | 'veteran' | 'marshal';
const games = Number(process.argv[3] ?? 40);
for (const [index, scenario] of SCENARIOS.entries()) {
  let p1 = 0, p2 = 0, draws = 0, turns = 0, flags = 0, attacks = 0, momentum = 0, returnLoss = 0;
  const start = Date.now();
  for (let g = 0; g < games; g++) {
    const random = seeded(g * 7919 + index);
    let state: GameState = withTerrain(createDeploymentState(scenario), randomTerrain({ symmetric: true }, random));
    state = readyDeployment(quickDeployment(state));
    // Past the handoff screen, Red deploys in turn.
    state = readyDeployment(quickDeployment({ ...state, phase: 'deployment' }));
    state = confirmHandoff(state);
    const aiRandom = seeded(g * 31 + 1);
    let steps = 0;
    while (!checkWinCondition(state) && !state.winner && state.turnNumber <= 40 && steps < 2000) {
      const step = computerStep(state, level, aiRandom);
      steps++;
      if (!step) { state = confirmHandoff(endTurn(state)); continue; }
      if (step.attackResult) { attacks++; if (step.attackResult.momentum) momentum++; returnLoss += (step.attackResult.returnFire ?? []).reduce((n, d) => n + d.damage, 0); }
      state = step.state;
    }
    const winner = state.winner ?? checkWinCondition(state);
    if (winner === 1) p1++; else if (winner === 2) p2++; else draws++;
    turns += state.turnNumber;
    const enemyHome = winner === 1 ? 3 : 0;
    if (winner && state.grid[enemyHome]![1]!.units.some(u => u.owner === winner)) flags++;
  }
  console.log(`${scenario.name.padEnd(16)} blue ${p1} red ${p2} draw ${draws} · avg turns ${(turns / games).toFixed(1)} · flag wins ${flags} · attacks/game ${(attacks / games).toFixed(1)} · momentum ${(momentum / games).toFixed(1)} · return-fire figs ${(returnLoss / games).toFixed(1)} · ${((Date.now() - start) / games).toFixed(0)}ms/game`);
}
