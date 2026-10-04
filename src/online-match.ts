// Supabase IO for online matches: create/join, deployment commit–reveal, the append-only turn log,
// and a live snapshot feed (Realtime push with a polling safety net). Rules live in online-core.
import { ensureAuth, generateMatchId, getSupabaseClient, withRetry } from './online';
import { hashFormation, randomSalt, type Formation, type MatchStatus, type TurnRecord } from './online-core';
import type { BattleCommand } from './commands';
import type { GameState, Player } from './types';

export interface MatchRecord {
  id: string;
  hostPlayer: string;
  guestPlayer: string | null;
  scenario: number;
  initialState: GameState;
  status: MatchStatus;
  turnCount: number;
}

export interface DeploymentRecord { seat: Player; commitHash: string; formation: Formation | null; salt: string | null }

/** Everything needed to rebuild the match locally. */
export interface MatchSnapshot { match: MatchRecord; deployments: DeploymentRecord[]; turns: TurnRecord[] }

interface MatchRow { id: string; host_player: string; guest_player: string | null; scenario: number; initial_state: GameState; status: MatchStatus; turn_count: number }
interface DeploymentRow { seat: Player; commit_hash: string; formation: Formation | null; salt: string | null }
interface TurnRow { turn_index: number; seat: Player; commands: BattleCommand[]; fingerprint: string }

const mapMatch = (row: MatchRow): MatchRecord => ({ id: row.id, hostPlayer: row.host_player, guestPlayer: row.guest_player, scenario: row.scenario,
  initialState: row.initial_state, status: row.status, turnCount: row.turn_count });
const mapDeployment = (row: DeploymentRow): DeploymentRecord => ({ seat: row.seat, commitHash: row.commit_hash, formation: row.formation, salt: row.salt });

export function seatOf(match: MatchRecord, uid: string): Player | null {
  return match.hostPlayer === uid ? 1 : match.guestPlayer === uid ? 2 : null;
}

// --- match lifecycle -------------------------------------------------------------------------

export async function createMatch(scenario: number, initialState: GameState): Promise<MatchRecord | null> {
  const uid = await ensureAuth();
  if (!uid) return null;
  const { data, error } = await getSupabaseClient().from('ib_matches')
    .insert({ id: generateMatchId(), host_player: uid, scenario, initial_state: initialState }).select().single();
  if (error || !data) { console.warn('createMatch failed', error); return null; }
  return mapMatch(data as MatchRow);
}

/** Load a match and take the guest seat if it is still free. Participants just get it back. */
export async function openMatch(id: string): Promise<{ match: MatchRecord; seat: Player } | { error: string }> {
  const uid = await ensureAuth();
  if (!uid) return { error: 'Could not sign in. Check your connection and try again.' };
  const client = getSupabaseClient();
  const loaded = await withRetry(() => client.from('ib_matches').select().eq('id', id).maybeSingle());
  if (loaded.error) return { error: 'Could not load the battle. Check your connection and try again.' };
  if (!loaded.data) return { error: 'This battle no longer exists, or it already has two commanders.' };
  const match = mapMatch(loaded.data as MatchRow);
  const seat = seatOf(match, uid);
  if (seat) return { match, seat };
  const joined = await client.from('ib_matches').update({ guest_player: uid, status: 'active' })
    .eq('id', id).is('guest_player', null).select().maybeSingle();
  if (joined.error || !joined.data) return { error: 'Another commander already took this battle.' };
  return { match: mapMatch(joined.data as MatchRow), seat: 2 };
}

export async function loadSnapshot(id: string): Promise<MatchSnapshot | null> {
  const client = getSupabaseClient();
  const [m, d, t] = await Promise.all([
    withRetry(() => client.from('ib_matches').select().eq('id', id).single()),
    withRetry(() => client.from('ib_deployments').select('seat, commit_hash, formation, salt').eq('match_id', id)),
    withRetry(() => client.from('ib_turns').select('turn_index, seat, commands, fingerprint').eq('match_id', id).order('turn_index')),
  ]).catch(() => [null, null, null] as const);
  if (!m?.data || m.error || !d?.data || d.error || !t?.data || t.error) return null;
  const rows = t.data as TurnRow[];
  // A gap means a read raced an insert; treat it as "unknown" and let the next poll fill it in.
  if (rows.some((row, i) => row.turn_index !== i)) return null;
  return {
    match: mapMatch(m.data as MatchRow),
    deployments: (d.data as DeploymentRow[]).map(mapDeployment),
    turns: rows.map(row => ({ seat: row.seat, commands: row.commands, fingerprint: row.fingerprint })),
  };
}

/** First finish wins: a resignation or result only lands while the match is still in play. */
export async function finishMatch(id: string, status: MatchStatus): Promise<boolean> {
  const res = await withRetry(() => getSupabaseClient().from('ib_matches').update({ status })
    .eq('id', id).in('status', ['open', 'active']).select('id'));
  return !res.error && (res.data?.length ?? 0) > 0;
}

// --- deployment commit–reveal ----------------------------------------------------------------
// The salt must survive a reload: without it the reveal can't be made and the match stalls.

const secretKey = (id: string) => `ib-formation-${id}`;
const pendingSecrets = new Map<string, { formation: Formation; salt: string }>();

export function storedFormation(id: string): { formation: Formation; salt: string } | null {
  try { return JSON.parse(localStorage.getItem(secretKey(id)) ?? 'null'); } catch { return null; }
}

export async function commitDeployment(id: string, seat: Player, formation: Formation): Promise<boolean> {
  const uid = await ensureAuth();
  if (!uid) return false;
  const salt = randomSalt(), commitHash = await hashFormation(formation, salt);
  try { localStorage.setItem(secretKey(id), JSON.stringify({ formation, salt })); } catch { /* reveal from memory this session */ }
  pendingSecrets.set(id, { formation, salt });
  const res = await withRetry(() => getSupabaseClient().from('ib_deployments')
    .insert({ match_id: id, seat, player: uid, commit_hash: commitHash }));
  return !res.error;
}
export async function revealDeployment(id: string, seat: Player): Promise<boolean> {
  const secret = pendingSecrets.get(id) ?? storedFormation(id);
  if (!secret) return false;
  const res = await withRetry(() => getSupabaseClient().from('ib_deployments')
    .update({ formation: secret.formation, salt: secret.salt, revealed_at: new Date().toISOString() })
    .eq('match_id', id).eq('seat', seat).is('formation', null).select('seat'));
  return !res.error;
}

export function forgetFormation(id: string): void {
  pendingSecrets.delete(id);
  try { localStorage.removeItem(secretKey(id)); } catch { /* nothing stored */ }
}

// --- turn log --------------------------------------------------------------------------------

/** Append our turn. The (match, turn_index) key makes this race-safe; a retried insert that already
 *  landed is a success when the stored fingerprint matches. */
export async function submitTurn(id: string, index: number, turn: TurnRecord): Promise<boolean> {
  const uid = await ensureAuth();
  if (!uid) return false;
  const client = getSupabaseClient();
  const res = await withRetry(() => client.from('ib_turns').insert({ match_id: id, turn_index: index, seat: turn.seat, player: uid,
    commands: turn.commands, fingerprint: turn.fingerprint }));
  if (!res.error) return true;
  if (res.error.code !== '23505') { console.warn('submitTurn failed', res.error); return false; }
  const stored = await client.from('ib_turns').select('fingerprint').eq('match_id', id).eq('turn_index', index).maybeSingle();
  return (stored.data as { fingerprint: string } | null)?.fingerprint === turn.fingerprint;
}

// --- live feed -------------------------------------------------------------------------------

const POLL_MS = 15_000;

/** Calls `onSnapshot` whenever the match may have changed: on any Realtime row change, on a slow
 *  poll (Realtime can silently drop after sleep/network changes), and when the tab becomes visible.
 *  Returns an unsubscribe function. */
export function watchMatch(id: string, onSnapshot: (snapshot: MatchSnapshot) => void): () => void {
  const client = getSupabaseClient();
  let closed = false, loading = false, again = false;
  const refresh = async () => {
    if (closed) return;
    if (loading) { again = true; return; }
    loading = true;
    try {
      const snapshot = await loadSnapshot(id);
      if (snapshot && !closed) onSnapshot(snapshot);
    } finally {
      loading = false;
      if (again) { again = false; void refresh(); }
    }
  };
  const channel = client.channel(`ib-match:${id}`);
  for (const [table, column] of [['ib_matches', 'id'], ['ib_deployments', 'match_id'], ['ib_turns', 'match_id']] as const) {
    channel.on('postgres_changes', { event: '*', schema: 'public', table, filter: `${column}=eq.${id}` }, () => void refresh());
  }
  channel.subscribe(status => { if (status === 'SUBSCRIBED') void refresh(); });
  const timer = setInterval(() => void refresh(), POLL_MS);
  const onVisible = () => { if (!document.hidden) void refresh(); };
  document.addEventListener('visibilitychange', onVisible);
  void refresh();
  return () => {
    closed = true;
    clearInterval(timer);
    document.removeEventListener('visibilitychange', onVisible);
    void client.removeChannel(channel);
  };
}
