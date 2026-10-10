// The ranked service shares the exact deterministic rules used by online clients.
import { checkWinCondition } from './actions';
import { computerStep } from './ai';
import type { AIDifficulty } from './ai';
import { BattleRecording, stateFingerprint } from './commands';
import { createDeploymentState, quickDeployment } from './deployment';
import { seeded } from './random';
import { applyTurn, extractFormation, hashFormation, placeFormation, playTurn, reconstructBattle, verifyFormation } from './online-core';
import type { Formation, TurnRecord } from './online-core';
import { RULES_VERSION, SCENARIOS } from './types';
import type { GameState, Player } from './types';

export { RULES_VERSION, reconstructBattle };
export type { AIDifficulty };
/** Matchmaking draws the map for a new waiting battle from these. */
export const RANKED_SCENARIO_COUNT = SCENARIOS.length;

export function rankedInitialState(scenario: unknown): GameState {
  if (!Number.isInteger(scenario) || !SCENARIOS[scenario as number]) throw new Error('Invalid scenario');
  return createDeploymentState(SCENARIOS[scenario as number]!);
}

export async function validateRankedReveal(initial: GameState, seat: Player, formation: unknown, salt: unknown, hash: string): Promise<void> {
  if (typeof salt !== 'string' || salt.length > 256 || !await verifyFormation(formation, salt, hash)) throw new Error('Formation does not match commitment');
  placeFormation(initial, seat, formation); // Reject foreign IDs, duplicates and illegal stacking.
}

export function refereeTurn(initial: GameState, blue: Formation, red: Formation, turns: TurnRecord[], proposed: TurnRecord): GameState {
  return applyTurn(reconstructBattle(initial, blue, red, turns), proposed).state;
}

// --- AI commanders ---------------------------------------------------------------------------
// They stand in for absent opponents and play through the same referee as everyone else.

/** The AI's formation and its commitment. `seed` is a secret hex string (at least 33 characters)
 *  fixed per battle, so a retry recomputes the same commitment and the opponent can't predict it. */
export async function rankedBotDeployment(initial: GameState, seat: Player, seed: string): Promise<{ formation: Formation; salt: string; commitHash: string }> {
  if (!/^[0-9a-f]{33,}$/.test(seed)) throw new Error('Invalid bot seed');
  const salt = seed.slice(0, 32);
  // The quick formation, sometimes mirrored, so it can't be learned per map.
  const mirror = parseInt(seed[32]!, 16) % 2 === 1;
  const formation = extractFormation(quickDeployment({ ...initial, currentPlayer: seat }), seat)
    .map(({ id, col }) => ({ id, col: mirror ? 2 - col : col }));
  placeFormation(initial, seat, formation);
  return { formation, salt, commitHash: await hashFormation(formation, salt) };
}

/** One full AI turn for the side to move, as the turn record a player would submit. The battle's secret
 *  `seed` (as for its deployment) and the turn vary its choices, so a line that beat it once doesn't
 *  simply win again, while a retry still plays the same turn. */
export function rankedBotTurn(state: GameState, difficulty: AIDifficulty, seed: string): TurnRecord {
  // The salt (seed[0..32]) is revealed with the formation and seed[32] shows in it; only the rest stays secret.
  if (!/^[0-9a-f]{41,}$/.test(seed)) throw new Error('Invalid bot seed');
  let hash = 0x811c9dc5; // FNV-1a
  for (const char of `${seed.slice(33)}|${state.turnNumber}|${state.currentPlayer}`) hash = Math.imul(hash ^ char.charCodeAt(0), 0x01000193);
  const random = seeded(hash);
  const seat = state.currentPlayer;
  const recording = new BattleRecording();
  let current = state;
  try {
    for (let i = 0; i < 40 && current.phase === 'playing'; i++) {
      const step = computerStep(current, difficulty, random);
      if (!step) break;
      // A winning order ends the battle, exactly as the command authority decides it.
      const winner = step.state.winner ?? checkWinCondition(step.state);
      const next: GameState = winner ? { ...step.state, phase: 'game-over', winner } : step.state;
      recording.capture(current, next, step.attackResult);
      current = next;
    }
  } catch (error) {
    // An order the referee would not accept: keep the orders recorded so far and end the turn.
    console.error('AI order not recordable', error);
  }
  const commands = recording.commandsFrom(0);
  if (current.phase === 'playing') commands.push({ type: 'endTurn' });
  return { seat, commands, fingerprint: stateFingerprint(playTurn(state, seat, commands).state) };
}
