// The ranked service shares the exact deterministic rules used by online clients.
import { createDeploymentState } from './deployment';
import { applyTurn, placeFormation, reconstructBattle, verifyFormation } from './online-core';
import type { Formation, TurnRecord } from './online-core';
import { RULES_VERSION, SCENARIOS } from './types';
import type { GameState, Player } from './types';

export { RULES_VERSION };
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
