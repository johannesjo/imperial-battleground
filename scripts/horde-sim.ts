// Horde runs fought AI against AI, to compare the classic field with the Open Field:
// `bun scripts/horde-sim.ts [recruit|veteran|marshal|emperor] [runs] [open]`. Blue takes the first route and the first card its reward offers;
// routes bring weather as in play, from their own seeded stream.
import { computerStep, type AIDifficulty } from '../src/ai';
import { checkWinCondition, confirmHandoff, endTurn } from '../src/actions';
import { applyHordeCard, breakCamp, chooseHordeCards, hordeReward, chooseHordeRoute, chooseHordeRoutes, completeHordeWave, createHordeBattle, HORDE_COMMANDERS, HORDE_FINAL_WAVE, startHorde, type HordeCommanderId } from '../src/horde';
import { quickDeployment, readyDeployment } from '../src/deployment';
import { seeded } from '../src/random';
import type { GameState } from '../src/types';

const level = (process.argv[2] ?? 'veteran') as AIDifficulty;
const runs = Number(process.argv[3] ?? 10);
const openField = process.argv[4] === 'open';

function fight(start: GameState, random: () => number): GameState {
  let state = readyDeployment(quickDeployment({ ...start, currentPlayer: 2 }));
  state = readyDeployment(quickDeployment({ ...state, phase: 'deployment' }));
  state = confirmHandoff(state);
  for (let steps = 0; !checkWinCondition(state) && !state.winner && state.turnNumber <= 40 && steps < 3000; steps++) {
    const step = computerStep(state, level, random);
    state = step ? step.state : confirmHandoff(endTurn(state));
  }
  const winner = state.winner ?? checkWinCondition(state);
  return { ...state, phase: 'game-over', winner: winner || undefined };
}

for (const commander of Object.keys(HORDE_COMMANDERS) as HordeCommanderId[]) {
  let waves = 0, wins = 0, battles = 0, turns = 0, ms = 0;
  for (let r = 0; r < runs; r++) {
    const random = seeded(r * 7919 + 13), skies = seeded(r * 31 + 7);
    let run = startHorde(random, { commander, openField });
    for (;;) {
      const t = Date.now();
      const final = fight(createHordeBattle(run), random);
      ms += Date.now() - t; battles++; turns += final.turnNumber;
      if (final.winner !== 1) break;
      waves++;
      if (run.wave >= HORDE_FINAL_WAVE) { wins++; break; }
      run = completeHordeWave(run, final);
      const card = hordeReward(run.plan) === 'camp' ? undefined : chooseHordeCards(run, random)[0];
      run = card ? applyHordeCard(run, card.id) : breakCamp(run);
      run = chooseHordeRoute(run, chooseHordeRoutes(run, random, random, skies)[0]!);
    }
  }
  console.log(`${commander.padEnd(12)} ${openField ? 'open' : 'classic'} · waves cleared ${(waves / runs).toFixed(1)} · runs won ${wins}/${runs} · avg turns ${(turns / battles).toFixed(1)} · ${(ms / battles).toFixed(0)}ms/battle`);
}
