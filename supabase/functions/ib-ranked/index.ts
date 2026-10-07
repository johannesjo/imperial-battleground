import { createClient } from 'npm:@supabase/supabase-js@2.117.2';
import { RULES_VERSION, rankedInitialState, validateRankedReveal, refereeTurn } from './referee.js';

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
const profileFields = 'display_name,rating,games,wins,losses';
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
  return { id: verified.player_id, name: player.displayName.trim().slice(0, 100) };
}
// Clients send their RULES_VERSION. Moves from older clients would desync, so they must update; a newer
// client means this referee is about to be replaced. Matches record the version they began under, and
// ib_ranked_mutate voids one on older rules (no rating change) as soon as a participant touches it.
const UPDATE_APP = 'This version of Imperial Battleground is out of date. Reload or update the app to keep playing ranked battles.';
const UPDATING = 'Ranked battles are being updated to a new version of the game. Try again in a few minutes.';
const VOIDED = 'This battle was started on an older version of the game and can\'t be continued. It was cancelled with no rating change.';
function checkRules(body: Record<string, unknown>) {
  const rules = body.rules, play = ['create', 'join', 'commit', 'reveal', 'turn'].includes(String(body.action));
  // Reads and profile changes work on any version. Resigning stays open to outdated clients: on an
  // outdated match it voids instead of rating.
  if ((play || body.action === 'resign') && Number.isInteger(rules) && Number(rules) > RULES_VERSION) throw new RequestError(UPDATING, 503);
  if (play && rules !== RULES_VERSION) throw new RequestError(UPDATE_APP, 426);
}
function checkMatchRules(m: { rules_version?: number; status: string }, action: string) {
  const rules = m.rules_version ?? 1;
  if (rules > RULES_VERSION) throw new RequestError(UPDATING, 503);
  if (rules < RULES_VERSION && action !== 'resign') throw new RequestError(VOIDED, 409);
}
const chars = 'abcdefghijkmnpqrstuvwxyz23456789';
function matchId() {
  // Rejection sampling: the alphabet contains 30 characters, not 32.
  let id = '';
  while (id.length < 6) for (const b of crypto.getRandomValues(new Uint8Array(16))) if (b < Math.floor(256 / chars.length) * chars.length && id.length < 6) id += chars[b % chars.length];
  return id;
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
    checkRules(body);
    if (body.action === 'profile') {
      const pgs = await verifyProfile(body.serverAuthCode);
      const p = await checked(db.rpc('ib_ranked_profile', { actor: uid, pgs_id: pgs.id, pgs_name: pgs.name }));
      return response({ profile: publicProfile(p) });
    }
    if (body.action === 'me') {
      // Profile card, battles awaiting either side, and recent rated results. No participant UUIDs.
      return response(await checked(db.rpc('ib_ranked_overview', { actor: uid })));
    }
    if (body.action === 'leaderboard') {
      return response(await checked(db.rpc('ib_ranked_leaderboard', { actor: uid })));
    }
    if (body.action === 'match') {
      if (typeof body.id !== 'string' || !/^[a-z2-9]{6}$/.test(body.id)) throw new Error('Invalid match id');
      const battle = await checked(db.rpc('ib_ranked_match_view', { actor: uid, m_id: body.id }));
      if (!battle) throw new Error('Not your match');
      return response({ battle });
    }
    if (body.action === 'deleteProfile') {
      await checked(db.rpc('ib_ranked_delete_profile', { actor: uid }));
      return response({ deleted: true });
    }
    if (body.action === 'create') {
      const initial = rankedInitialState(body.scenario);
      for (let attempt = 0; attempt < 3; attempt++) {
        let result;
        try { result = await db.rpc('ib_ranked_mutate', { op: 'create', actor: uid, m_id: matchId(), payload: { scenario: body.scenario, initial, rules: RULES_VERSION } }); }
        catch { throw new RequestError('Backend unavailable; retry', 503); }
        const { data, error } = result;
        if (!error) { checkMatchRules(data, 'create'); return response({ match: data }); }
        if (error.code !== '23505') await checked(Promise.resolve({ data, error }));
      }
      throw new Error('Invite creation failed; retry');
    }
    if (!['join', 'commit', 'reveal', 'turn', 'resign'].includes(body.action)) throw new Error('Unknown action');
    if (typeof body.id !== 'string' || !/^[a-z2-9]{6}$/.test(body.id)) throw new Error('Invalid match id');
    let payload: Record<string, unknown> = { rules: RULES_VERSION };
    if (body.action === 'commit') {
      if (![1, 2].includes(body.seat) || typeof body.commitHash !== 'string' || !/^[0-9a-f]{64}$/.test(body.commitHash)) throw new Error('Invalid commitment');
      payload = { ...payload, seat: body.seat, commitHash: body.commitHash };
    }
    if (body.action === 'reveal' || body.action === 'turn') {
      const m = await checked(db.from('ib_matches').select('*').eq('id', body.id).eq('ranked', true).single());
      const seat = m.host_player === uid ? 1 : m.guest_player === uid ? 2 : null;
      if (!seat) throw new Error('Not your match');
      if ((m.rules_version ?? 1) !== RULES_VERSION && ['open', 'active'].includes(m.status)) {
        // Replaying an older log under these rules would fail verification: void the match instead.
        checkMatchRules(await checked(db.rpc('ib_ranked_mutate', { op: body.action, actor: uid, m_id: body.id, payload })), body.action);
      }
      const deployments = await checked(db.from('ib_deployments').select('*').eq('match_id', body.id).order('seat'));
      if (body.action === 'reveal') {
        if (body.seat !== undefined && body.seat !== seat) throw new Error('Wrong seat');
        const d = deployments.find(d => d.seat === seat);
        if (!d || deployments.length !== 2) throw new Error('Both players must commit first');
        await validateRankedReveal(m.initial_state, seat, body.formation, body.salt, d.commit_hash);
        payload = { ...payload, formation: body.formation, salt: body.salt };
      } else {
        if (!Number.isInteger(body.index) || body.index < 0 || !body.turn || body.turn.seat !== seat) throw new Error('Invalid turn');
        const prior = await checked(db.from('ib_turns').select('*').eq('match_id', body.id).eq('turn_index', body.index).maybeSingle());
        if (prior) {
          // Compare JSONB in SQL: PostgreSQL may reorder command object keys.
          const match = await checked(db.rpc('ib_ranked_mutate', { op: 'turn', actor: uid, m_id: body.id, payload: { ...payload, index: body.index, commands: body.turn.commands, fingerprint: body.turn.fingerprint } }));
          return response({ match });
        }
        if (m.status !== 'active' || body.index !== m.turn_count) throw new Error('Turn changed; reload');
        if (Date.parse(m.last_move_at) < Date.now() - 14 * 86400000) {
          await checked(db.rpc('ib_ranked_mutate', { op: 'turn', actor: uid, m_id: body.id, payload: { ...payload, index: body.index } }));
          throw new RequestError('Match expired before this turn was accepted', 409);
        }
        if (deployments.length !== 2 || deployments.some(d => !d.formation)) throw new Error('Both formations must be revealed first');
        const rows: Array<{ seat: number; commands: unknown; fingerprint: string }> = [];
        // PostgREST caps each response; paginate so long games replay completely.
        while (rows.length < m.turn_count) {
          const page = await checked(db.from('ib_turns').select('seat,commands,fingerprint').eq('match_id', body.id).lt('turn_index', m.turn_count).order('turn_index').range(rows.length, rows.length + 499));
          if (!page.length) throw new Error('Turn log incomplete');
          rows.push(...page);
        }
        const state = refereeTurn(m.initial_state, deployments[0].formation, deployments[1].formation, rows, body.turn);
        payload = { ...payload, index: body.index, commands: body.turn.commands, fingerprint: body.turn.fingerprint, winner: state.winner };
      }
    }
    const match = await checked(db.rpc('ib_ranked_mutate', { op: body.action, actor: uid, m_id: body.id, payload }));
    checkMatchRules(match, body.action);
    if (body.action === 'turn' && match.turn_count <= body.index) throw new RequestError('Match expired before this turn was accepted', 409);
    return response({ match });
  } catch (error) {
    const status = error instanceof RequestError ? error.status : 400;
    return response({ error: error instanceof Error ? error.message : 'Ranked request failed' }, status);
  }
});
