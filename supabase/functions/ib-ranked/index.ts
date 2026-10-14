import { createClient } from 'npm:@supabase/supabase-js@2.117.2';
import { RANKED_SCENARIO_COUNT, RULES_VERSION, rankedBotDeployment, rankedBotTurn, rankedInitialState, reconstructBattle, validateRankedReveal, refereeTurn } from './referee.js';

const required = (key: string) => {
  const value = Deno.env.get(key);
  if (!value) throw new Error(`Missing server configuration: ${key}`);
  return value;
};
const db = createClient(required('SUPABASE_URL'), required('SUPABASE_SERVICE_ROLE_KEY'), {
  auth: { persistSession: false, autoRefreshToken: false },
});
const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
const profileFields = 'display_name,avatar_url,rating,games,wins,losses';
const publicProfile = (p: Record<string, unknown> | null) => p && Object.fromEntries(profileFields.split(',').map(k => [k, p[k]]));
class RequestError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}
async function checked<T>(request: PromiseLike<{ data: T; error: { message: string; code?: string } | null }>): Promise<T> {
  let result;
  try { result = await request; } catch { throw new RequestError('Backend unavailable; retry', 503); }
  const { data, error } = result;
  if (error) throw new RequestError(error.message, /^(23505|23503|23514|42501|P0001|22\d\d\d|PGRST1\d\d)$/.test(error.code ?? '') ? 400 : 503);
  return data;
}
async function google(url: string, init: RequestInit = {}) {
  let res: Response;
  try { res = await fetch(url, { ...init, signal: AbortSignal.timeout(15000) }); }
  catch { throw new RequestError('Google Play Games unavailable; retry', 503); }
  if (!res.ok) throw new RequestError('Google Play Games verification failed; sign in again', res.status >= 500 || res.status === 429 ? 503 : 400);
  try { return await res.json(); }
  catch { throw new RequestError('Google returned an invalid response; retry', 503); }
}
async function verifyProfile(code: unknown) {
  if (typeof code !== 'string' || code.length < 10 || code.length > 4096) throw new Error('Missing Play Games server authorization code');
  const token = await google('https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ code, client_id: required('GOOGLE_WEB_CLIENT_ID'), client_secret: required('GOOGLE_WEB_CLIENT_SECRET'), grant_type: 'authorization_code', redirect_uri: '' }),
  });
  if (typeof token.access_token !== 'string') throw new Error('Google token exchange failed');
  const headers = { Authorization: `Bearer ${token.access_token}` };
  const verified = await google(`https://games.googleapis.com/games/v1/applications/${encodeURIComponent(required('PGS_APP_ID'))}/verify`, { headers });
  const player = await google('https://games.googleapis.com/games/v1/players/me', { headers });
  if (typeof verified.player_id !== 'string' || player.playerId !== verified.player_id
      || typeof player.displayName !== 'string' || !player.displayName.trim()) throw new Error('Play Games player verification failed');
  // Only Google-hosted pictures (see ib_valid_avatar in migration 0011); anything else is left out.
  const avatar = typeof player.avatarImageUrl === 'string' && player.avatarImageUrl.length <= 600
    && /^https:\/\/([a-z0-9-]+\.)*(googleusercontent|ggpht)\.com\/[^\s"'<>\\]+$/.test(player.avatarImageUrl) ? player.avatarImageUrl : null;
  return { id: verified.player_id, name: player.displayName.trim().slice(0, 100), avatar };
}
// Matches keep the RULES_VERSION they were set up under in initial_state.rules (absent: 1). Clients
// send theirs; moves from another version would desync, so they must reload or update.
// Ranked opponents are only ever drawn by matchmaking: a battle arranged with a friend makes it
// trivial to feed one account wins. Older apps still offer invites and joining by code.
const NO_INVITES = 'Ranked battles are only against random opponents. Use Find random opponent; invite friends from Multiplayer instead.';
const UPDATE_APP = 'This version of Imperial Battleground doesn\'t match the ranked server. Reload or update the app to keep playing ranked battles.';
const VOIDED = (m: { initial_state?: { rules?: number } }) => `This battle was started on ${rulesOf(m) > RULES_VERSION ? 'a newer' : 'an older'} version of the game and can't be continued. It was cancelled with no rating change.`;
const rulesOf = (m: { initial_state?: { rules?: number } }) => m.initial_state?.rules ?? 1;
/** A match on other rules can never be finished here: abandon it, with no rating change. */
const voidMatch = (id: string) => checked(db.from('ib_matches').update({ status: 'abandoned' }).eq('id', id).eq('ranked', true)
  .in('status', ['open', 'active']).select().maybeSingle());
const chars = 'abcdefghijkmnpqrstuvwxyz23456789';
function matchId() {
  // Rejection sampling: the alphabet contains 30 characters, not 32.
  let id = '';
  while (id.length < 6) for (const b of crypto.getRandomValues(new Uint8Array(16))) if (b < Math.floor(256 / chars.length) * chars.length && id.length < 6) id += chars[b % chars.length];
  return id;
}
async function turnLog(id: string, count: number) {
  const rows: Array<{ seat: number; commands: unknown; fingerprint: string }> = [];
  // PostgREST caps each response; paginate so long games replay completely.
  while (rows.length < count) {
    const page = await checked(db.from('ib_turns').select('seat,commands,fingerprint').eq('match_id', id).lt('turn_index', count).order('turn_index').range(rows.length, rows.length + 499));
    if (!page.length) throw new Error('Turn log incomplete');
    rows.push(...page);
  }
  return rows;
}

// --- AI commanders (migration 0009) ---------------------------------------------------------
// They take the seat of a matchmaking battle nobody joined and move through the same referee
// calls as players. Their moves run after the response, so a player's request never waits on them.
const runtime = (globalThis as { EdgeRuntime?: { waitUntil(task: Promise<unknown>): void } }).EdgeRuntime;
async function background(task: () => Promise<unknown>) {
  const run = task().catch(error => console.error('AI commander failed', error));
  if (runtime) runtime.waitUntil(run); else await run;
}
/** Per battle and secret, so a retry recomputes the AI's commitment but its opponent can't predict it. */
async function botSeed(id: string) {
  const encode = (text: string) => new TextEncoder().encode(text);
  const key = await crypto.subtle.importKey('raw', encode(required('SUPABASE_SERVICE_ROLE_KEY')), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = await crypto.subtle.sign('HMAC', key, encode(`ib-ranked-bot|${id}`));
  return Array.from(new Uint8Array(mac), b => b.toString(16).padStart(2, '0')).join('');
}
/** Make whatever move the AI commander in battle `id` owes. It commits only once its opponent has
 *  committed, and reveals only once they have revealed: its formation can never inform theirs, and
 *  nobody can look at it first and then decline to reveal, letting a battle they'd lose lapse unrated. */
async function playBot(id: string) {
  const m = await checked(db.from('ib_matches').select('*').eq('id', id).eq('ranked', true).maybeSingle());
  if (!m || m.status !== 'active' || !m.guest_player) return;
  const bot = await checked(db.from('ib_ranked_bots').select('player,difficulty').in('player', [m.host_player, m.guest_player]).maybeSingle());
  if (!bot) return;
  if (rulesOf(m) !== RULES_VERSION) { await voidMatch(id); return; }
  const seat = m.host_player === bot.player ? 1 : 2;
  const act = (op: string, payload: Record<string, unknown>) => checked(db.rpc('ib_ranked_mutate', { op, actor: bot.player, m_id: id, payload }));
  const deployments = await checked(db.from('ib_deployments').select('*').eq('match_id', id).order('seat'));
  const own = deployments.find(d => d.seat === seat), other = deployments.find(d => d.seat !== seat);
  if (!own?.formation) {
    if (!other) return;
    const { formation, salt, commitHash } = await rankedBotDeployment(m.initial_state, seat, await botSeed(id));
    if (own && own.commit_hash !== commitHash) throw new Error(`AI commitment for ${id} cannot be revealed`);
    if (!own) await act('commit', { seat, commitHash });
    if (other.formation) await act('reveal', { formation, salt });
    return;
  }
  if (!other?.formation || m.turn_count % 2 !== seat - 1) return;
  const rows = await turnLog(id, m.turn_count);
  const blue = deployments[0].formation, red = deployments[1].formation;
  const state = reconstructBattle(m.initial_state, blue, red, rows);
  if (state.phase !== 'playing') return;
  const turn = rankedBotTurn(state, bot.difficulty, await botSeed(id));
  const after = refereeTurn(m.initial_state, blue, red, rows, turn);
  await act('turn', { index: m.turn_count, commands: turn.commands, fingerprint: turn.fingerprint, winner: after.winner });
}

Deno.serve(async req => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: cors });
  if (req.method !== 'POST') return response({ error: 'Use POST' }, 405);
  try {
    const bearer = req.headers.get('Authorization')?.match(/^Bearer (.+)$/i)?.[1];
    if (!bearer) return response({ error: 'Google sign-in required' }, 401);
    let auth;
    try { auth = await db.auth.getUser(bearer); } catch { throw new RequestError('Authentication unavailable; retry', 503); }
    const { data: { user }, error } = auth;
    if (error && (error.status ?? 0) >= 500) throw new RequestError('Authentication unavailable; retry', 503);
    if (error || !user || user.is_anonymous || !user.identities?.some(i => i.provider === 'google')) return response({ error: 'Permanent Google sign-in required' }, 401);
    const text = await req.text();
    if (text.length > 100000) return response({ error: 'Request too large' }, 413);
    const body = JSON.parse(text);
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('Invalid request');
    const uid = user.id;
    if (body.action === 'create') throw new RequestError(NO_INVITES, 403);
    // Reads, profile changes and resigning work on any version. Clients that predate versioning send none: rules 1.
    if (['create', 'matchmake', 'join', 'commit', 'reveal', 'turn'].includes(body.action) && (body.rules ?? 1) !== RULES_VERSION) throw new RequestError(UPDATE_APP, 426);
    if (body.action === 'profile') {
      const pgs = await verifyProfile(body.serverAuthCode);
      let p: Record<string, unknown> | null = await checked(db.rpc('ib_ranked_profile', { actor: uid, pgs_id: pgs.id, pgs_name: pgs.name }));
      // The picture is a nicety: a database without migration 0011 still signs the player in.
      try { p = await checked(db.from('ib_ranked_profiles').update({ avatar_url: pgs.avatar }).eq('player', uid).select().maybeSingle()) ?? p; }
      catch (error) { console.error('Saving the Play Games avatar failed', error); }
      return response({ profile: publicProfile(p) });
    }
    if (body.action === 'me') {
      // Seat AI commanders now too, in case the minute job is not scheduled.
      try { await checked(db.rpc('ib_ranked_assign_bots', {})); } catch (error) { console.error('Seating AI commanders failed', error); }
      // Profile card, battles awaiting either side, and recent rated results. No participant UUIDs.
      const overview = await checked(db.rpc('ib_ranked_overview', { actor: uid }));
      // Catch up on any move an AI commander still owes, e.g. after a failed run.
      for (const battle of overview?.matches ?? []) if (battle.state === 'their_turn' && battle.opponent?.bot) await background(() => playBot(battle.id));
      return response(overview);
    }
    if (body.action === 'leaderboard') {
      return response(await checked(db.rpc('ib_ranked_leaderboard', { actor: uid })));
    }
    if (body.action === 'match') {
      if (typeof body.id !== 'string' || !/^[a-z2-9]{6}$/.test(body.id)) throw new Error('Invalid match id');
      const battle = await checked(db.rpc('ib_ranked_match_view', { actor: uid, m_id: body.id }));
      if (!battle) throw new Error('Not your match');
      if (battle.opponent?.bot) await background(() => playBot(body.id));
      return response({ battle });
    }
    if (body.action === 'deleteProfile') {
      await checked(db.rpc('ib_ranked_delete_profile', { actor: uid }));
      return response({ deleted: true });
    }
    if (body.action === 'matchmake') {
      // Matchmaking draws the map; it is used only if nobody is waiting and a new battle opens.
      const scenario = Math.floor(Math.random() * RANKED_SCENARIO_COUNT);
      const initial = rankedInitialState(scenario);
      for (let attempt = 0; attempt < 3; attempt++) {
        let result;
        try {
          result = await db.rpc('ib_ranked_matchmake', { actor: uid, m_id: matchId(), payload: { rules: RULES_VERSION, scenario, initial } });
        } catch { throw new RequestError('Backend unavailable; retry', 503); }
        const { data, error } = result;
        // A waiting battle reused from older rules is voided; the next attempt opens a fresh one.
        if (!error && rulesOf(data) !== RULES_VERSION) { await voidMatch(data.id); continue; }
        if (!error) return response({ match: data });
        if (error.code !== '23505') await checked(Promise.resolve({ data, error }));
      }
      throw new Error('Matchmaking failed; retry');
    }
    if (!['join', 'commit', 'reveal', 'turn', 'resign', 'cancel'].includes(body.action)) throw new Error('Unknown action');
    if (typeof body.id !== 'string' || !/^[a-z2-9]{6}$/.test(body.id)) throw new Error('Invalid match id');
    const m = await checked(db.from('ib_matches').select('*').eq('id', body.id).eq('ranked', true).maybeSingle());
    if (!m) throw new Error('Ranked match not found');
    const seat = m.host_player === uid ? 1 : m.guest_player === uid ? 2 : null;
    // Joining reopens a battle the player already has a seat in; nobody takes a seat by code.
    if (body.action === 'join' && !seat) throw new RequestError(NO_INVITES, 403);
    if (rulesOf(m) !== RULES_VERSION && ['open', 'active'].includes(m.status) && seat) {
      const voided = await voidMatch(body.id);
      // Nothing updated: the match finished meanwhile, so report its actual state.
      if (body.action === 'resign' || body.action === 'cancel') return response({ match: voided ?? await checked(db.from('ib_matches').select('*').eq('id', body.id).single()) });
      throw new RequestError(VOIDED(m), 409);
    }
    if (body.action === 'cancel') {
      if (seat !== 1) throw new Error('Not your match');
      // Withdraw the host's unjoined battle, but never one an opponent joined meanwhile: resigning
      // that would cost Elo. Unchanged, the current row tells the client it was joined.
      const cancelled = await checked(db.from('ib_matches').update({ status: 'abandoned' }).eq('id', body.id).eq('ranked', true)
        .eq('host_player', uid).eq('status', 'open').is('guest_player', null).select().maybeSingle());
      return response({ match: cancelled ?? await checked(db.from('ib_matches').select('*').eq('id', body.id).single()) });
    }
    let payload: Record<string, unknown> = {};
    if (body.action === 'commit') {
      if (![1, 2].includes(body.seat) || typeof body.commitHash !== 'string' || !/^[0-9a-f]{64}$/.test(body.commitHash)) throw new Error('Invalid commitment');
      payload = { seat: body.seat, commitHash: body.commitHash };
    }
    if (body.action === 'reveal' || body.action === 'turn') {
      if (!seat) throw new Error('Not your match');
      const deployments = await checked(db.from('ib_deployments').select('*').eq('match_id', body.id).order('seat'));
      if (body.action === 'reveal') {
        if (body.seat !== undefined && body.seat !== seat) throw new Error('Wrong seat');
        const d = deployments.find(d => d.seat === seat);
        if (!d || deployments.length !== 2) throw new Error('Both players must commit first');
        await validateRankedReveal(m.initial_state, seat, body.formation, body.salt, d.commit_hash);
        payload = { formation: body.formation, salt: body.salt };
      } else {
        if (!Number.isInteger(body.index) || body.index < 0 || !body.turn || body.turn.seat !== seat) throw new Error('Invalid turn');
        const prior = await checked(db.from('ib_turns').select('*').eq('match_id', body.id).eq('turn_index', body.index).maybeSingle());
        if (prior) {
          // Compare JSONB in SQL: PostgreSQL may reorder command object keys.
          const match = await checked(db.rpc('ib_ranked_mutate', { op: 'turn', actor: uid, m_id: body.id, payload: { index: body.index, commands: body.turn.commands, fingerprint: body.turn.fingerprint } }));
          return response({ match });
        }
        if (m.status !== 'active' || body.index !== m.turn_count) throw new Error('Turn changed; reload');
        if (Date.parse(m.last_move_at) < Date.now() - 14 * 86400000) {
          await checked(db.rpc('ib_ranked_mutate', { op: 'turn', actor: uid, m_id: body.id, payload: { index: body.index } }));
          throw new RequestError('Match expired before this turn was accepted', 409);
        }
        if (deployments.length !== 2 || deployments.some(d => !d.formation)) throw new Error('Both formations must be revealed first');
        const rows = await turnLog(body.id, m.turn_count);
        const state = refereeTurn(m.initial_state, deployments[0].formation, deployments[1].formation, rows, body.turn);
        payload = { index: body.index, commands: body.turn.commands, fingerprint: body.turn.fingerprint, winner: state.winner };
      }
    }
    const match = await checked(db.rpc('ib_ranked_mutate', { op: body.action, actor: uid, m_id: body.id, payload }));
    if (body.action === 'turn' && match.turn_count <= body.index) throw new RequestError('Match expired before this turn was accepted', 409);
    // The AI commander answers a commitment, a reveal or a turn.
    if (body.action === 'commit' || body.action === 'reveal' || body.action === 'turn') await background(() => playBot(body.id));
    return response({ match });
  } catch (error) {
    const status = error instanceof RequestError ? error.status : 400;
    return response({ error: error instanceof Error ? error.message : 'Ranked request failed' }, status);
  }
});
