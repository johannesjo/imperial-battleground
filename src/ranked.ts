// Android identity and the server-authoritative ranked API. Casual sessions stay separate.
import { Capacitor, registerPlugin } from '@capacitor/core';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { SUPABASE_KEY, SUPABASE_URL } from './online';
import { RULES_VERSION } from './types';

interface RankedIdentity {
  isAvailable(): Promise<{ available: boolean }>;
  signIn(): Promise<{ idToken: string; nonce: string; serverAuthCode: string }>;
}
const identity = registerPlugin<RankedIdentity>('RankedIdentity');
let client: SupabaseClient | undefined;
export function getRankedClient(): SupabaseClient {
  return client ??= createClient(SUPABASE_URL, SUPABASE_KEY, { auth: { storageKey: 'ib-ranked-auth' } });
}
export interface RankedProfile {
  display_name: string; rating: number; games: number; wins: number; losses: number;
  peak_rating?: number;
  /** Fewer than ten rated games: ratings move faster (K=40 instead of 32). */
  provisional?: boolean;
  /** Ladder position among rated players; ties share a rank. Null until the first rated result. */
  rank?: number | null;
  /** This card belongs to the signed-in player. */
  you?: boolean;
}
/** `expired`: past the 14-day idle limit and waiting for the server to resolve it. */
export type RankedBattleState = 'invite' | 'your_turn' | 'their_turn' | 'expired' | 'won' | 'lost' | 'abandoned';
export interface RankedBattle {
  id: string; scenario: number; status: string;
  state?: RankedBattleState; deploying?: boolean; turn_count?: number;
  /** This player's formation is committed; during deployment their remaining move is the reveal. */
  sealed?: boolean;
  /** Opened by "Find opponent": any player searching next is paired into it. */
  matchmaking?: boolean;
  opponent?: RankedProfile | null;
}
export interface RankedResult {
  match_id: string; scenario: number | null; opponent: string | null;
  won: boolean; delta: number; reason: 'battle' | 'resign' | 'timeout'; finished_at: string;
}
export interface RankedAccount { profile: RankedProfile | null; matches: RankedBattle[]; history?: RankedResult[] }
export interface RankedLeaderboard { players: RankedProfile[]; you?: RankedProfile | null }
/** One battle from this player's side: who they face, what is at stake, and the rated outcome. */
export interface RankedBattleView {
  seat: 1 | 2; status: string; expired?: boolean;
  opponent: RankedProfile | null;
  stakes: { win: number; loss: number } | null;
  result: { won: boolean; reason: RankedResult['reason']; delta: number; rating: number; rank: number | null } | null;
}

// Imperial ranks by rating. Everyone starts at 1200, a Sergeant.
const RANK_TITLES: ReadonlyArray<readonly [number, string]> = [
  [1850, 'Marshal'], [1700, 'General'], [1550, 'Colonel'], [1450, 'Major'], [1350, 'Captain'],
  [1250, 'Lieutenant'], [1150, 'Sergeant'], [1050, 'Corporal'],
];
export function rankTitle(rating: number): string {
  return RANK_TITLES.find(([min]) => rating >= min)?.[1] ?? 'Recruit';
}
/** The next title up and how many points it needs, or null for a Marshal. */
export function nextRank(rating: number): { title: string; needed: number } | null {
  const next = [...RANK_TITLES].reverse().find(([min]) => min > rating);
  return next ? { title: next[1], needed: next[0] - rating } : null;
}
/** How far through the current title the rating is, 0–1, for the profile's progress bar. Recruits count up from 950. */
export function rankProgress(rating: number): number {
  const next = [...RANK_TITLES].reverse().find(([min]) => min > rating);
  if (!next) return 1;
  const floor = RANK_TITLES.find(([min]) => rating >= min)?.[0] ?? next[0] - 100;
  return Math.min(1, Math.max(0, (rating - floor) / (next[0] - floor)));
}

/** Compact relative time for result lists: "just now", "5 min ago", "3 h ago", "2 d ago", then a date. */
export function timeAgo(iso: string, now = Date.now()): string {
  const minutes = Math.floor((now - Date.parse(iso)) / 60000);
  if (!Number.isFinite(minutes)) return '';
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)} h ago`;
  if (minutes < 30 * 24 * 60) return `${Math.floor(minutes / (24 * 60))} d ago`;
  return new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

/** "+16", "−12" (typographic minus) or "0". */
export function formatDelta(delta: number): string {
  return delta > 0 ? `+${delta}` : delta < 0 ? `\u2212${-delta}` : '0';
}

/** Short status for the battle list, from this player's point of view. */
export function battleStateLabel(battle: RankedBattle): string {
  switch (battle.state) {
    case 'invite': return battle.matchmaking ? 'Searching for an opponent' : 'Waiting for an opponent to join';
    case 'your_turn': return !battle.deploying ? 'Your turn' : battle.sealed ? 'Your move · reveal formation' : 'Your move · deploy';
    case 'their_turn': return battle.deploying ? 'Opponent deploying' : 'Opponent’s turn';
    case 'expired': return 'Idle limit reached · resolving';
    case 'won': return 'Victory';
    case 'lost': return 'Defeat';
    case 'abandoned': return 'Abandoned';
    default: return battle.status.replaceAll('_', ' ');
  }
}

/** How a rated battle ended, from this player's side. */
export function resultHeadline(result: Pick<RankedResult, 'won' | 'reason'>): string {
  if (result.reason === 'resign') return result.won ? 'Won by resignation' : 'Resigned';
  if (result.reason === 'timeout') return result.won ? 'Won on time' : 'Lost on time';
  return result.won ? 'Victory' : 'Defeat';
}
export const FORMER_OPPONENT = 'a former commander';
export function resultLabel(result: RankedResult): string {
  return `${resultHeadline(result)} vs ${result.opponent ?? FORMER_OPPONENT} · ${formatDelta(result.delta)}`;
}

export function profileSummary(profile: RankedProfile): string {
  const parts = [`${rankTitle(profile.rating)} · ${profile.rating} Elo`];
  if (profile.rank) parts.push(`#${profile.rank}`);
  parts.push(`${profile.wins}W ${profile.losses}L`);
  if (profile.peak_rating && profile.peak_rating > profile.rating) parts.push(`peak ${profile.peak_rating}`);
  return parts.join(' · ');
}

export async function rankedAvailable(): Promise<boolean> {
  if (Capacitor.getPlatform() !== 'android' || !Capacitor.isPluginAvailable('RankedIdentity')) return false;
  try { return (await identity.isAvailable()).available; } catch { return false; }
}
export class RankedError extends Error {
  /** `outdated`: the referee runs other rules, so this app must be reloaded or updated (HTTP 426). */
  constructor(message: string, readonly retryable: boolean, readonly outdated = false) { super(message); }
}

/** Every request names this client's rules version; the referee refuses moves from apps on another version.
 *  A hung request would otherwise block retries; a timeout counts as a retryable failure. Profile
 *  linking and deletion get longer: the server makes several Google or database calls, and a
 *  client-side timeout after the server already linked a single-use code forces a new sign-in. */
const REQUEST_TIMEOUT_MS = 20_000;
const SLOW_ACTIONS: Record<string, number> = { profile: 60_000, deleteProfile: 60_000 };
export async function rankedRequest<T>(action: string, params: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await getRankedClient().functions.invoke('ib-ranked', { body: { action, rules: RULES_VERSION, ...params }, timeout: SLOW_ACTIONS[action] ?? REQUEST_TIMEOUT_MS });
  if (!error) return data as T;
  const response = error.context instanceof Response ? error.context : null;
  let message = 'Ranked play is unavailable. Check your connection and try again.';
  if (response) {
    const body = await response.clone().json().catch(() => null) as { error?: unknown } | null;
    if (typeof body?.error === 'string') message = body.error;
  }
  throw new RankedError(message, !response || response.status >= 500 || response.status === 429, response?.status === 426);
}

export async function signInRanked(): Promise<RankedProfile> {
  if (!await rankedAvailable()) throw new Error('Ranked play needs the Android app from Google Play. Update it if Ranked is unavailable.');
  const { idToken, nonce, serverAuthCode } = await identity.signIn();
  const { error } = await getRankedClient().auth.signInWithIdToken({ provider: 'google', token: idToken, nonce });
  if (error) throw new Error('Google sign-in failed. Please try again.');
  // A Play Games code is single-use: never automatically retry this exchange.
  const { profile } = await rankedRequest<{ profile: RankedProfile }>('profile', { serverAuthCode });
  return profile;
}

export function rankedInviteId(value: string): string | null {
  const input = value.trim();
  if (/^[a-z2-9]{6}$/.test(input)) return input;
  try {
    const id = new URL(input).searchParams.get('match');
    return id && /^[a-z2-9]{6}$/.test(id) ? id : null;
  } catch { return null; }
}

const FINISHED = ['host_won', 'guest_won'];
/** The line above the command panel during a ranked battle. `status` is the live match status, which
 *  can be newer than the fetched view; `updating` is false once fetching its result has given up. Kept short: on phones it shares one line of the panel. */
export function rankedBattleNote(view: RankedBattleView | null, status = view?.status, updating = true): { text: string; tone: 'win' | 'loss' | null } {
  if (view?.result) {
    const { delta, rating, rank } = view.result;
    return { tone: view.result.won ? 'win' : 'loss',
      text: `${resultHeadline(view.result)} · ${formatDelta(delta)} Elo · now ${rating} (${rankTitle(rating)}${rank ? `, #${rank}` : ''})` };
  }
  if (status === 'abandoned') return { tone: null, text: 'Ranked · Abandoned · no rating change' };
  if (status && FINISHED.includes(status)) {
    return { tone: null, text: updating ? 'Ranked · Battle over · rating updating…' : 'Ranked · Battle over · open Ranked for your rating' };
  }
  if (view?.expired) return { tone: null, text: 'Ranked · Idle limit reached · resolving' };
  const opponent = view?.opponent;
  if (!opponent) return { tone: null, text: 'Ranked · Wins and losses affect Elo' };
  // Stakes first: on phones a long opponent name is what gets truncated.
  const stakes = view.stakes ? ` · Win ${formatDelta(view.stakes.win)} / Loss ${formatDelta(view.stakes.loss)}` : '';
  return { tone: null, text: `Ranked${stakes} · vs ${opponent.display_name} (${opponent.rating})` };
}
