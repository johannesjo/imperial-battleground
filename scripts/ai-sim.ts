// AI vs AI battles on every scenario with seeded terrain, to compare rule changes:
// `bun scripts/ai-sim.ts [recruit|veteran|marshal|emperor] [games] [open] [fog|rain|mud]`; `open` plays the Open Field variant, and a
// weather fights every battle in it (as Horde routes do). Results are repeatable for the same rules and AI.
import { computerStep, type AIDifficulty } from '../src/ai';
import { checkWinCondition, confirmHandoff, endTurn, overwatchVolley } from '../src/actions';
import { flagSquare } from '../src/game-state';
import { createDeploymentState, quickDeployment, readyDeployment } from '../src/deployment';
import { openFieldTerrain, randomTerrain, withTerrain } from '../src/terrain';
import { seeded } from '../src/random';
import { SCENARIOS, WEATHERS } from '../src/types';
import type { GameState, Weather } from '../src/types';

const level = (process.argv[2] ?? 'veteran') as AIDifficulty;
const games = Number(process.argv[3] ?? 40);
const options = process.argv.slice(4);
const open = options.includes('open');
const weather = options.find((o): o is Weather => (WEATHERS as readonly string[]).includes(o));
for (const [index, scenario] of SCENARIOS.entries()) {
  let p1 = 0, p2 = 0, draws = 0, turns = 0, flags = 0, attacks = 0, returnLoss = 0, standTo = 0, volleys = 0, shoves = 0;
  const start = Date.now();
  for (let g = 0; g < games; g++) {
    const random = seeded(g * 7919 + index);
    let state: GameState = open ? withTerrain(createDeploymentState(scenario, true), openFieldTerrain(random))
      : withTerrain(createDeploymentState(scenario), randomTerrain({ symmetric: true }, random));
    if (weather) state = { ...state, weather };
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
      if (step.attackResult) { attacks++; returnLoss += (step.attackResult.returnFire ?? []).reduce((n, d) => n + d.damage, 0); }
      if (step.attackResult?.shove) shoves++;
      if (overwatchVolley(step.state)) volleys++;
      const alerts = (s: GameState) => s.grid.flat().flatMap(sq => sq.units).filter(u => u.alert).length;
      if (alerts(step.state) > alerts(state)) standTo++;
      state = step.state;
    }
    const winner = state.winner ?? checkWinCondition(state);
    if (winner === 1) p1++; else if (winner === 2) p2++; else draws++;
    turns += state.turnNumber;
    const flag = winner && flagSquare(state, winner === 1 ? 2 : 1);
    if (flag && state.grid[flag.row]![flag.col]!.units.some(u => u.owner === winner)) flags++;
  }
  console.log(`${scenario.name.padEnd(16)} blue ${p1} red ${p2} draw ${draws} · avg turns ${(turns / games).toFixed(1)} · flag wins ${flags} · attacks/game ${(attacks / games).toFixed(1)} · return-fire figs ${(returnLoss / games).toFixed(1)} · stand to ${(standTo / games).toFixed(1)} · volleys ${(volleys / games).toFixed(1)}${open ? ` · shoves ${(shoves / games).toFixed(1)}` : ''} · ${((Date.now() - start) / games).toFixed(0)}ms/game`);
}
