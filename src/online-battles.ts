// "Your battles": the casual online battles this player can return to, and whose move each one waits on.
// Pure, so the list reads the same in tests; the queries are in online-match.ts.
import type { Player } from './types';
import { seatIdentity, type PlayerIdentity } from './player-identity';

export interface MatchListRow { id: string; host_player: string; guest_player: string | null; scenario: number; status: string; turn_count: number; last_move_at: string;
  host_name?: string | null; host_avatar?: string | null; guest_name?: string | null; guest_avatar?: string | null }
export interface DeploymentListRow { match_id: string; seat: Player; revealed_at: string | null }

export type MyBattleState = 'invite' | 'your_turn' | 'their_turn';
export interface MyBattle {
  id: string;
  scenario: number;
  seat: Player;
  state: MyBattleState;
  /** Still arranging armies: `turnCount` means nothing yet. */
  deploying: boolean;
  /** Our formation is sealed while both are still hidden; opening the battle reveals it. */
  sealed: boolean;
  turnCount: number;
  lastMoveAt: string;
  /** Who holds the other seat, as far as they chose to say. */
  opponent: PlayerIdentity;
}

/** One battle from `uid`'s side, or null when it is over or not theirs. */
export function myBattle(row: MatchListRow, deployments: DeploymentListRow[], uid: string): MyBattle | null {
  const seat: Player | null = row.host_player === uid ? 1 : row.guest_player === uid ? 2 : null;
  if (!seat || (row.status !== 'open' && row.status !== 'active')) return null;
  const opponent = seat === 1 ? seatIdentity(row.guest_name, row.guest_avatar) : seatIdentity(row.host_name, row.host_avatar);
  const base = { id: row.id, scenario: row.scenario, seat, turnCount: row.turn_count, lastMoveAt: row.last_move_at, opponent };
  if (!row.guest_player) return { ...base, state: 'invite', deploying: true, sealed: deployments.some(d => d.match_id === row.id && d.seat === seat) };
  const mine = deployments.find(d => d.match_id === row.id && d.seat === seat);
  const theirs = deployments.find(d => d.match_id === row.id && d.seat !== seat);
  if (!mine?.revealed_at || !theirs?.revealed_at) {
    // Deploy, or reveal once both are sealed: either way the move is ours until our part is done.
    const ours = !mine || (!!theirs && !mine.revealed_at);
    return { ...base, state: ours ? 'your_turn' : 'their_turn', deploying: true, sealed: !!mine };
  }
  const toMove: Player = row.turn_count % 2 === 0 ? 1 : 2;
  return { ...base, state: toMove === seat ? 'your_turn' : 'their_turn', deploying: false, sealed: false };
}

/** Battles waiting on this player first, then the most recently active. */
export function sortMyBattles(battles: MyBattle[]): MyBattle[] {
  return [...battles].sort((a, b) => Number(b.state === 'your_turn') - Number(a.state === 'your_turn')
    || Date.parse(b.lastMoveAt) - Date.parse(a.lastMoveAt));
}

export function myBattleLabel(battle: MyBattle): string {
  if (battle.state === 'invite') return 'Waiting for a friend to join';
  if (battle.state === 'your_turn') return !battle.deploying ? 'Your turn' : battle.sealed ? 'Your move · start battle' : 'Your move · deploy';
  return battle.deploying ? 'Opponent deploying' : 'Opponent’s turn';
}

/** The menu card's badge: gold while any battle awaits this player, muted while they only wait on others. */
export function battlesBadge(states: readonly (string | undefined)[], inviteText = 'Invite open'): { text: string; yourTurn: boolean } | null {
  const yours = states.filter(state => state === 'your_turn').length;
  if (yours) return { text: yours === 1 ? 'Your turn!' : `Your turn! (${yours})`, yourTurn: true };
  if (states.includes('their_turn')) return { text: 'Opponent’s turn', yourTurn: false };
  if (states.includes('invite')) return { text: inviteText, yourTurn: false };
  return null;
}

/** The line above the board in a casual battle, once the opponent has given a name. */
export function casualBattleNote(opponent: PlayerIdentity): string | null {
  return opponent.name ? `Multiplayer · vs ${opponent.name}` : null;
}
