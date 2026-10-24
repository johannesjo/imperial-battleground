// Pure online-match logic: no Supabase, no DOM. Both clients (and any future server referee)
// rebuild a match from `initial deployment state + two revealed formations + ordered turns`.
import { confirmHandoff } from './actions';
import { applyBattleCommand, commandEnvelope, stateFingerprint } from './commands';
import type { BattleCommand } from './commands';
import { getHomeRow } from './game-state';
import { createDeploymentState, placeDeployment, readyDeployment, resetDeployment } from './deployment';
import { SCENARIOS } from './types';
import { BRAVE_ID_PREFIX } from './combat';
import type { AttackResult, GameState, Player, Unit } from './types';

export type { BattleCommand };

/** Units placed on a home row, in placement order (order decides stack and defence order). */
export type Formation = Array<{ id: string; col: number }>;

/** One player's turn: every order they gave, ending in `endTurn` unless the battle ended mid-turn. */
/** `fingerprint` is taken after the next player's handoff is confirmed (or at game over). */
export interface TurnRecord { seat: Player; commands: BattleCommand[]; fingerprint: string }

/** Host plays Blue (player 1, moves first); the guest plays Red. */
export function seatForTurn(index: number): Player {
  return index % 2 === 0 ? 1 : 2;
}

export function extractFormation(state: GameState, player: Player): Formation {
  const row = getHomeRow(player, state);
  return state.grid[row]!.flatMap(sq => sq.units.filter(u => u.owner === player).map(u => ({ id: u.id, col: sq.position.col })));
}

function validFormation(value: unknown): value is Formation {
  return Array.isArray(value) && value.length > 0 && value.length <= 9 && value.every(p => !!p && typeof p === 'object'
    && typeof p.id === 'string' && p.id.length > 0 && p.id.length <= 100 && Number.isInteger(p.col) && p.col >= 0 && p.col <= 2);
}

/** The host writes the starting state, so the guest checks it is exactly the scenario's: same
 *  terrain and fresh armies, differing only in unit ids. */
export function isFairInitialState(state: unknown, scenario: number): state is GameState {
  const reference = SCENARIOS[scenario] && createDeploymentState(SCENARIOS[scenario]);
  if (!reference || !state || typeof state !== 'object') return false;
  const candidate = state as GameState;
  const ids = new Set<string>();
  const shape = (s: GameState) => {
    const unit = (u: Unit) => { ids.add(String(u.id)); return [u.type, u.owner, u.level, u.wounds ?? 0, u.hasMoved, u.hasAttacked, u.movedSquares, u.experience, u.maxLevel, u.powerBonus]; };
    // Command Cards are a local variant: an online starting state must not carry a deck.
    return JSON.stringify([s.currentPlayer, s.phase, s.turnNumber, s.actionPoints, s.maxActionPoints, s.winner, s.extraOrders, s.reserveOrders, s.deploymentReady, s.holdTurns, s.cards,
      s.grid?.map(row => row.map(sq => [sq.position, sq.terrain, sq.units.length])), s.p1Reserve?.map(unit), s.p2Reserve?.map(unit)]);
  };
  try {
    const same = shape(candidate) === shape(reference);
    const count = candidate.p1Reserve.length + candidate.p2Reserve.length;
    ids.clear(); shape(candidate);
    // Mounted braves are marked by id and are Horde-only; a host must not smuggle them in.
    return same && ids.size === count && [...ids].every(id => id.length > 0 && id.length <= 100 && !id.startsWith(BRAVE_ID_PREFIX));
  } catch { return false; }
}

/** Place `formation` for `player` and mark them ready, exactly as the local deployment screen does. */
export function applyFormation(state: GameState, player: Player, formation: unknown): GameState {
  return readyDeployment(placeFormation(state, player, formation));
}

/** Arrange `player`'s home row as `formation` without marking the side ready. */
export function placeFormation(state: GameState, player: Player, formation: unknown): GameState {
  if (state.phase !== 'deployment' || !validFormation(formation)) throw new Error('Invalid formation');
  let next = resetDeployment({ ...state, currentPlayer: player });
  for (const { id, col } of formation) {
    const placed = placeDeployment(next, id, { col, row: getHomeRow(player, state) });
    if (placed === next) throw new Error('Illegal formation placement');
    next = placed;
  }
  return next;
}

/** The opening battle state once both formations are revealed: Blue to move. */
export function battleStart(initial: GameState, blue: unknown, red: unknown): GameState {
  if (initial.phase !== 'deployment' || initial.deploymentReady?.length) throw new Error('Match must start in deployment');
  const afterBlue = applyFormation(initial, 1, blue);
  const afterRed = applyFormation({ ...afterBlue, phase: 'deployment' }, 2, red);
  if (afterRed.phase !== 'handoff') throw new Error('Both armies must be ready');
  return confirmHandoff({ ...afterRed, selectedSquare: null, combatLog: [] });
}

export interface AppliedStep { before: GameState; after: GameState; attack?: AttackResult }

/** Replay one turn through the command authority. Handoffs are confirmed automatically online:
 *  there is no shared screen to pass, so `continue` is never part of the log. */
export function applyTurn(state: GameState, turn: TurnRecord): { state: GameState; steps: AppliedStep[] } {
  const played = playTurn(state, turn.seat, turn.commands);
  if (stateFingerprint(played.state) !== turn.fingerprint) throw new Error('Turn outcome does not match its fingerprint');
  return played;
}

/** `applyTurn` without the fingerprint check: what a turn's orders lead to, e.g. to fingerprint a new turn. */
export function playTurn(state: GameState, seat: Player, commands: BattleCommand[]): { state: GameState; steps: AppliedStep[] } {
  if (state.phase !== 'playing' || state.currentPlayer !== seat) throw new Error('Not this seat\'s turn');
  if (!Array.isArray(commands) || commands.length === 0 || commands.length > 200) throw new Error('Invalid turn');
  const steps: AppliedStep[] = [];
  let current = state;
  for (const [i, command] of commands.entries()) {
    if (current.phase !== 'playing') throw new Error('Orders after the turn ended');
    if (command?.type === 'continue' || command?.type === 'concede') throw new Error('Not a turn order');
    if (command?.type === 'card') throw new Error('Command Cards are not played online');
    const { state: next, attackResult } = applyBattleCommand(current, commandEnvelope(current, 0, command), 0);
    steps.push({ before: current, after: next, attack: attackResult });
    current = next.phase === 'handoff' ? confirmHandoff(next) : next;
    const last = i === commands.length - 1;
    // A turn ends exactly once: by ending it, or by winning.
    if (!last && (command.type === 'endTurn' || current.phase === 'game-over')) throw new Error('Orders after the turn ended');
    if (last && command.type !== 'endTurn' && current.phase !== 'game-over') throw new Error('Turn was not finished');
  }
  return { state: current, steps };
}

/** Rebuild the current battle from the durable log. Throws on any tampered or desynced turn. */
export function reconstructBattle(initial: GameState, blue: unknown, red: unknown, turns: readonly TurnRecord[]): GameState {
  let state = battleStart(initial, blue, red);
  for (const [index, turn] of turns.entries()) {
    if (turn.seat !== seatForTurn(index)) throw new Error('Turn submitted by the wrong seat');
    state = applyTurn(state, turn).state;
  }
  return state;
}

/** Handoff confirmations are local presentation; only real orders enter the online log. */
export function turnCommands(commands: readonly BattleCommand[]): BattleCommand[] {
  return commands.filter(c => c.type !== 'continue');
}

// --- commit–reveal for hidden deployment -----------------------------------------------------
// A formation has only a few thousand possibilities, so the commitment includes a random secret
// salt; SHA-256 keeps the committer bound to it (a 32-bit hash could be ground for a collision).

export function randomSalt(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
}

export async function hashFormation(formation: Formation, salt: string): Promise<string> {
  const data = new TextEncoder().encode(`${salt}|${JSON.stringify(formation.map(p => [p.id, p.col]))}`);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
}

export async function verifyFormation(formation: unknown, salt: unknown, commitHash: string): Promise<boolean> {
  return validFormation(formation) && typeof salt === 'string' && salt.length >= 16
    && await hashFormation(formation, salt) === commitHash;
}

// --- player-facing status --------------------------------------------------------------------

export type MatchStatus = 'open' | 'active' | 'host_won' | 'guest_won' | 'abandoned';

export function winnerStatus(winner: Player): MatchStatus {
  return winner === 1 ? 'host_won' : 'guest_won';
}

export function resignStatus(seat: Player): MatchStatus {
  return seat === 1 ? 'guest_won' : 'host_won';
}

export function statusWinner(status: MatchStatus): Player | null {
  return status === 'host_won' ? 1 : status === 'guest_won' ? 2 : null;
}
