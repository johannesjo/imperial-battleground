// Supabase IO for online matches: create/join, deployment commit–reveal, the append-only turn log,
// and a live snapshot feed (Realtime push with a polling safety net). Rules live in online-core.
import { ensureAuth, generateMatchId, getSupabaseClient, isPermanentError, withRetry } from './online';
import { hashFormation, randomSalt, type Formation, type MatchStatus, type TurnRecord } from './online-core';
import type { BattleCommand } from './commands';
import type { GameState, Player } from './types';
import { getRankedClient, RankedError, rankedRequest } from './ranked';
import { onlineIdentity, seatIdentity, type PlayerIdentity } from './player-identity';
import { myBattle, sortMyBattles, type DeploymentListRow, type MatchListRow, type MyBattle } from './online-battles';

export interface MatchRecord {
  id: string;
  hostPlayer: string;
  guestPlayer: string | null;
  scenario: number;
  initialState: GameState;
  status: MatchStatus;
  turnCount: number;
  ranked: boolean;
  /** Ranked only: opened by random matchmaking, so any searching player can be paired into it. */
  matchmaking: boolean;
  /** Casual only: the name and picture each seat chose to show. Ranked names come from the referee. */
  players: Record<Player, PlayerIdentity>;
}

export interface DeploymentRecord { seat: Player; commitHash: string; formation: Formation | null; salt: string | null }

/** Everything needed to rebuild the match locally. */
export interface MatchSnapshot { match: MatchRecord; deployments: DeploymentRecord[]; turns: TurnRecord[] }

interface MatchRow { id: string; host_player: string; guest_player: string | null; scenario: number; initial_state: GameState; status: MatchStatus; turn_count: number; ranked?: boolean; matchmaking?: boolean;
  host_name?: string | null; host_avatar?: string | null; guest_name?: string | null; guest_avatar?: string | null }
interface DeploymentRow { seat: Player; commit_hash: string; formation: Formation | null; salt: string | null }
interface TurnRow { turn_index: number; seat: Player; commands: BattleCommand[]; fingerprint: string }

const mapMatch = (row: MatchRow): MatchRecord => ({ id: row.id, hostPlayer: row.host_player, guestPlayer: row.guest_player, scenario: row.scenario,
  initialState: row.initial_state, status: row.status, turnCount: row.turn_count, ranked: row.ranked === true,
  matchmaking: row.ranked === true && row.matchmaking === true,
  players: { 1: seatIdentity(row.host_name, row.host_avatar), 2: seatIdentity(row.guest_name, row.guest_avatar) } });
const mapDeployment = (row: DeploymentRow): DeploymentRecord => ({ seat: row.seat, commitHash: row.commit_hash, formation: row.formation, salt: row.salt });

export function seatOf(match: MatchRecord, uid: string): Player | null {
  return match.hostPlayer === uid ? 1 : match.guestPlayer === uid ? 2 : null;
}

const matchClient = (ranked: boolean) => ranked ? getRankedClient() : getSupabaseClient();
async function matchUser(ranked: boolean): Promise<string | null> {
  if (!ranked) return ensureAuth();
  const { data: { session } } = await getRankedClient().auth.getSession();
  return session?.user.id ?? null;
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

/** Open an invite link: participants get their match back, anyone else takes the free guest seat.
 *  Idempotent on the server (ib_join_match), so a retry after a lost response is safe. */
export async function openMatch(id: string, ranked = false): Promise<{ match: MatchRecord; seat: Player } | { error: string }> {
  const uid = await matchUser(ranked);
  if (!uid) return { error: 'Could not sign in. Check your connection and try again.' };
  if (ranked) {
    const { match: row } = await rankedRequest<{ match: MatchRow }>('join', { id });
    const match = mapMatch(row), seat = seatOf(match, uid);
    return seat ? { match, seat } : { error: 'This battle already has two commanders.' };
  }
  // A set-returning RPC: read the array rather than .maybeSingle(), whose zero-row case is an error.
  const joined = await withRetry(() => getSupabaseClient().rpc('ib_join_match', { m_id: id }));
  if (joined.error) return { error: 'Could not load the battle. Check your connection and try again.' };
  const row = (joined.data as MatchRow[] | null)?.[0];
  if (!row) return { error: 'This battle no longer exists, or it already has two commanders.' };
  const match = mapMatch(row);
  const seat = seatOf(match, uid);
  return seat ? { match, seat } : { error: 'This battle no longer exists, or it already has two commanders.' };
}

export async function loadSnapshot(id: string, ranked = false): Promise<MatchSnapshot | null> {
  const client = matchClient(ranked);
  const [m, d, t] = await Promise.all([
    withRetry(() => client.from('ib_matches').select().eq('id', id).single()),
    withRetry(() => client.from('ib_deployments').select('seat, commit_hash, formation, salt').eq('match_id', id)),
    withRetry(() => client.from('ib_turns').select('turn_index, seat, commands, fingerprint').eq('match_id', id).order('turn_index').range(0, 499)),
  ]).catch(() => [null, null, null] as const);
  if (!m?.data || m.error || !d?.data || d.error || !t?.data || t.error) return null;
  const rows = t.data as TurnRow[];
  while (rows.length < (m.data as MatchRow).turn_count) {
    const page = await withRetry(() => client.from('ib_turns').select('turn_index, seat, commands, fingerprint')
      .eq('match_id', id).order('turn_index').range(rows.length, rows.length + 499));
    if (page.error || !page.data?.length) return null;
    rows.push(...page.data as TurnRow[]);
  }
  // A snapshot must describe a single revision, even if a turn lands between reads.
  if (rows.length !== (m.data as MatchRow).turn_count) return null;
  // A gap means a read raced an insert; treat it as "unknown" and let the next poll fill it in.
  if (rows.some((row, i) => row.turn_index !== i)) return null;
  return {
    match: mapMatch(m.data as MatchRow),
    deployments: (d.data as DeploymentRow[]).map(mapDeployment),
    turns: rows.map(row => ({ seat: row.seat, commands: row.commands, fingerprint: row.fingerprint })),
  };
}

/** Write a result. First finish wins: it only lands while the match is still in play. Returns
 *  false only when a retry could help; an already finished or refused match counts as settled. */
export async function finishMatch(id: string, status: MatchStatus, ranked = false): Promise<boolean> {
  if (ranked) {
    // Ranked wins come from verified turns. This path is only used for explicit resignation.
    await rankedRequest('resign', { id });
    return true;
  }
  const res = await withRetry(() => getSupabaseClient().from('ib_matches').update({ status })
    .eq('id', id).in('status', ['open', 'active']).select('id'));
  if (res.error && isPermanentError(res.error.code)) console.warn('finishMatch refused', res.error);
  return !res.error || isPermanentError(res.error.code);
}

/** Write this player's name and picture onto their seat of a casual battle, unless `shown` already matches.
 *  Best effort: offline, or on a database without migration 0012, the seat simply stays unnamed. */
export async function shareIdentity(id: string, seat: Player, shown?: PlayerIdentity): Promise<void> {
  const mine = onlineIdentity();
  if (shown && shown.name === mine.name && shown.avatar === mine.avatar) return;
  const side = seat === 1 ? 'host' : 'guest';
  const res = await withRetry(() => getSupabaseClient().from('ib_matches').update({ [`${side}_name`]: mine.name, [`${side}_avatar`]: mine.avatar })
    .eq('id', id).eq('ranked', false).in('status', ['open', 'active'])).catch(() => null);
  if (res?.error) console.warn('shareIdentity failed', res.error);
}

/** The casual battles this device's player is still in, or null when they can't be read (offline).
 *  Never signs in: a player who has not played online yet simply has none. */
export async function loadMyBattles(): Promise<MyBattle[] | null> {
  const client = getSupabaseClient();
  let uid: string | undefined;
  try {
    // Not always local: an expired token is refreshed over the network, and offline that fails with an error
    // while the session is kept. That is "unknown", not "no battles".
    const { data, error } = await client.auth.getSession();
    if (error) return null;
    uid = data.session?.user.id;
  } catch { return null; }
  if (!uid) return [];
  // Row-level security already limits reads to the player's own seats.
  const list = (columns: string) => withRetry(() => client.from('ib_matches').select(columns)
    .eq('ranked', false).in('status', ['open', 'active']).order('last_move_at', { ascending: false }).limit(50)).catch(() => null);
  const base = 'id, host_player, guest_player, scenario, status, turn_count, last_move_at';
  let matches = await list(`${base}, host_name, host_avatar, guest_name, guest_avatar`);
  // Undefined column: the database predates player names (migration 0012).
  if (matches?.error?.code === '42703') matches = await list(base);
  if (!matches || matches.error || !matches.data) return null;
  const ended = endedBattles();
  const all = matches.data as unknown as MatchListRow[], rows = all.filter(row => !ended.includes(row.id));
  // Once the server lists a battle as over, there is nothing left to hide.
  const stillOpen = ended.filter(id => all.some(row => row.id === id));
  if (stillOpen.length !== ended.length) saveEndedBattles(stillOpen);
  if (!rows.length) return [];
  const deployments = await withRetry(() => client.from('ib_deployments').select('match_id, seat, revealed_at')
    .in('match_id', rows.map(row => row.id))).catch(() => null);
  if (!deployments || deployments.error || !deployments.data) return null;
  return sortMyBattles(rows.flatMap(row => myBattle(row, deployments.data as DeploymentListRow[], uid) ?? []));
}

// A battle won by its last logged turn stays active until the loser's client confirms it. This device saw it
// end, so it leaves the list here rather than wait on the loser.
const ENDED_KEY = 'ib-ended-battles';
function endedBattles(): string[] {
  try { const ids: unknown = JSON.parse(localStorage.getItem(ENDED_KEY) ?? '[]'); return Array.isArray(ids) ? ids.filter(id => typeof id === 'string') : []; }
  catch { return []; }
}
function saveEndedBattles(ids: string[]): void {
  try { if (ids.length) localStorage.setItem(ENDED_KEY, JSON.stringify(ids.slice(-50))); else localStorage.removeItem(ENDED_KEY); } catch { /* listed until the server catches up */ }
}
export function markBattleEnded(id: string): void {
  const ids = endedBattles();
  if (!ids.includes(id)) saveEndedBattles([...ids, id]);
}

// --- deployment commit–reveal ----------------------------------------------------------------
// The salt must survive a reload: without it the reveal can't be made and the match stalls.

const secretKey = (id: string, rankedSeat?: Player) => rankedSeat ? `ib-ranked-formation-${id}-${rankedSeat}` : `ib-formation-${id}`;
const pendingSecrets = new Map<string, { formation: Formation; salt: string }>();

export function storedFormation(id: string, rankedSeat?: Player): { formation: Formation; salt: string } | null {
  try { return JSON.parse(localStorage.getItem(secretKey(id, rankedSeat)) ?? 'null'); } catch { return null; }
}

/** Seal our formation. If a commitment already landed (lost response, another tab), keep it and its
 *  secret: re-salting would make the reveal unverifiable and kill the match. */
export async function commitDeployment(id: string, seat: Player, formation: Formation, ranked = false): Promise<boolean> {
  const uid = await matchUser(ranked);
  if (!uid) return false;
  const rankedSeat = ranked ? seat : undefined;
  const key = secretKey(id, rankedSeat);
  const existing = await committedHash(id, seat, ranked);
  if (existing === undefined) return false;
  if (existing) return ownsCommitment(id, existing, rankedSeat);
  const salt = randomSalt(), commitHash = await hashFormation(formation, salt);
  try { localStorage.setItem(key, JSON.stringify({ formation, salt })); } catch { /* reveal from memory this session */ }
  pendingSecrets.set(key, { formation, salt });
  if (ranked) {
    try { await rankedRequest('commit', { id, seat, commitHash }); return true; }
    catch (error) {
      if (error instanceof RankedError && error.outdated) throw error;
      const landed = await committedHash(id, seat, true);
      return !!landed && ownsCommitment(id, landed, rankedSeat);
    }
  }
  const res = await withRetry(() => getSupabaseClient().from('ib_deployments')
    .insert({ match_id: id, seat, player: uid, commit_hash: commitHash }));
  if (!res.error) return true;
  if (res.error.code !== '23505') return false;
  const landed = await committedHash(id, seat);
  return !!landed && ownsCommitment(id, landed, rankedSeat);
}

/** Our seat's commitment on the server: the hash, null if none yet, undefined if unreachable. */
async function committedHash(id: string, seat: Player, ranked = false): Promise<string | null | undefined> {
  const res = await withRetry(() => matchClient(ranked).from('ib_deployments').select('commit_hash')
    .eq('match_id', id).eq('seat', seat).maybeSingle());
  return res.error ? undefined : (res.data as { commit_hash: string } | null)?.commit_hash ?? null;
}

async function ownsCommitment(id: string, commitHash: string, rankedSeat?: Player): Promise<boolean> {
  const secret = pendingSecrets.get(secretKey(id, rankedSeat)) ?? storedFormation(id, rankedSeat);
  return !!secret && await hashFormation(secret.formation, secret.salt) === commitHash;
}
export async function revealDeployment(id: string, seat: Player, ranked = false): Promise<boolean> {
  const rankedSeat = ranked ? seat : undefined;
  const secret = pendingSecrets.get(secretKey(id, rankedSeat)) ?? storedFormation(id, rankedSeat);
  if (!secret) return false;
  if (ranked) {
    // Throws only when this app is outdated: retrying can't help then.
    try { await rankedRequest('reveal', { id, seat, ...secret }); return true; }
    catch (error) { if (error instanceof RankedError && error.outdated) throw error; return false; }
  }
  const res = await withRetry(() => getSupabaseClient().from('ib_deployments')
    .update({ formation: secret.formation, salt: secret.salt, revealed_at: new Date().toISOString() })
    .eq('match_id', id).eq('seat', seat).is('formation', null).select('seat'));
  return !res.error;
}

export function forgetFormation(id: string): void {
  for (const seat of [undefined, 1, 2] as const) {
    const key = secretKey(id, seat);
    pendingSecrets.delete(key);
    try { localStorage.removeItem(key); } catch { /* nothing stored */ }
  }
}

// --- turn log --------------------------------------------------------------------------------

/** Append our turn. The (match, turn_index) key makes this race-safe; a retried insert that already
 *  landed is a success when the stored fingerprint matches. `rejected` means retrying can't help:
 *  the slot holds a different turn, or the match is no longer in play. */
export async function submitTurn(id: string, index: number, turn: TurnRecord, ranked = false): Promise<'sent' | 'retry' | 'rejected' | 'outdated'> {
  if (ranked) {
    try {
      const { match } = await rankedRequest<{ match: MatchRow }>('turn', { id, index, turn });
      return match.turn_count > index ? 'sent' : 'rejected';
    }
    catch (error) { return !(error instanceof RankedError) || error.retryable ? 'retry' : error.outdated ? 'outdated' : 'rejected'; }
  }
  const uid = await ensureAuth();
  if (!uid) return 'retry';
  const client = getSupabaseClient();
  const res = await withRetry(() => client.from('ib_turns').insert({ match_id: id, turn_index: index, seat: turn.seat, player: uid,
    commands: turn.commands, fingerprint: turn.fingerprint }));
  if (!res.error) return 'sent';
  if (res.error.code !== '23505') { console.warn('submitTurn failed', res.error); return isPermanentError(res.error.code) ? 'rejected' : 'retry'; }
  const stored = await client.from('ib_turns').select('fingerprint').eq('match_id', id).eq('turn_index', index).maybeSingle();
  if (stored.error) return 'retry';
  return (stored.data as { fingerprint: string } | null)?.fingerprint === turn.fingerprint ? 'sent' : 'rejected';
}

// --- live feed -------------------------------------------------------------------------------

const POLL_MS = 15_000;

/** Calls `onSnapshot` whenever the match may have changed: on any Realtime row change, on a slow
 *  poll (Realtime can silently drop after sleep/network changes), and when the tab becomes visible.
 *  Returns an unsubscribe function. */
export function watchMatch(id: string, onSnapshot: (snapshot: MatchSnapshot) => void, ranked = false, onMissing?: () => void): () => void {
  const client = matchClient(ranked);
  let closed = false, loading = false, again = false;
  const refresh = async () => {
    if (closed) return;
    if (loading) { again = true; return; }
    loading = true;
    try {
      const snapshot = await loadSnapshot(id, ranked);
      if (snapshot && !closed) onSnapshot(snapshot);
      else if (!closed && ranked && onMissing) {
        const check = await client.from('ib_matches').select('id').eq('id', id).maybeSingle();
        if (!closed && !check.error && !check.data) onMissing();
      }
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
