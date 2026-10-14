// Exercise the actual Edge handler with its Supabase/Google transport boundaries replaced.
import { afterAll, beforeAll, beforeEach, expect, spyOn, test } from 'bun:test';
import { unlink } from 'node:fs/promises';
import { RULES_VERSION } from '../types';
import { rankedBotDeployment, rankedBotTurn, rankedInitialState, refereeTurn } from '../ranked-referee';
import { battleStart, verifyFormation } from '../online-core';

let handle: (req: Request) => Promise<Response>;
const user = { id: '11111111-1111-1111-1111-111111111111', is_anonymous: false, identities: [{ provider: 'google' }] };
const match = { initial_state: { rules: RULES_VERSION }, id: 'ranked', host_player: user.id, guest_player: 'guest', ranked: true, status: 'active', turn_count: 1, last_move_at: new Date().toISOString() };
const calls: Array<Record<string, unknown>> = [];
let fixtures: Record<string, { data: unknown; error: { code: string; message: string } | null }>;
const db = {
  auth: { getUser: async () => ({ data: { user }, error: null }) },
  from: (table: string) => {
    const query = Object.assign(Promise.resolve(fixtures[table]), {
      select: () => query, eq: () => query, maybeSingle: () => query, single: () => query,
      order: () => query, or: () => query, limit: () => query, gt: () => query, is: () => query, lt: () => query, range: () => query,
      update: (values: Record<string, unknown>) => { calls.push({ update: table, values }); return query; }, in: () => query,
    });
    return query;
  },
  rpc: async (name: string, args: Record<string, unknown>) => {
    calls.push(args);
    if (fixtures[`rpc:${name}`]) return fixtures[`rpc:${name}`];
    return { data: name === 'ib_ranked_profile'
      ? { player: user.id, pgs_player_id: args.pgs_id, display_name: args.pgs_name, rating: 1200, games: 0, wins: 0, losses: 0 }
      : match, error: null };
  },
};
const globals = globalThis as typeof globalThis & { Deno?: unknown; __ibRankedDb?: unknown };
const oldDeno = globals.Deno;
const originalFetch = globalThis.fetch;
const bundlePath = `/tmp/ib-ranked-edge-test-${process.pid}.mjs`;
beforeAll(async () => {
  globals.__ibRankedDb = db;
  globals.Deno = { env: { get: () => 'test-config' }, serve: (handler: typeof handle) => { handle = handler; } };
  const built = await Bun.build({ entrypoints: ['supabase/functions/ib-ranked/index.ts'], target: 'bun', plugins: [{
    name: 'test-supabase', setup(build) {
      build.onResolve({ filter: /^npm:/ }, () => ({ path: 'supabase', namespace: 'test' }));
      build.onLoad({ filter: /.*/, namespace: 'test' }, () => ({ contents: 'export const createClient = () => globalThis.__ibRankedDb;', loader: 'js' }));
    },
  }] });
  if (!built.success) throw new AggregateError(built.logs);
  await Bun.write(bundlePath, built.outputs[0]!);
  await import(bundlePath);
});
beforeEach(() => {
  calls.length = 0;
  user.is_anonymous = false;
  fixtures = {
    ib_matches: { data: match, error: null },
    ib_deployments: { data: [], error: null },
    ib_turns: { data: { player: user.id, commands: [{ to: { row: 1, col: 1 }, type: 'move', ids: ['unit'] }], fingerprint: '12345678' }, error: null },
    ib_ranked_profiles: { data: null, error: null },
    ib_ranked_bots: { data: null, error: null },
  };
  globalThis.fetch = originalFetch;
});
afterAll(async () => {
  globals.Deno = oldDeno;
  delete globals.__ibRankedDb;
  globalThis.fetch = originalFetch;
  await unlink(bundlePath);
});
// Clients send their rules version with every request.
const request = (body: unknown) => handle(new Request('https://test/ib-ranked', { method: 'POST', headers: { Authorization: 'Bearer token' },
  body: JSON.stringify(body && typeof body === 'object' ? { rules: RULES_VERSION, ...body } : body) }));

test('Edge authentication rejects missing, invalid, anonymous and non-Google sessions before mutations', async () => {
  const auth = spyOn(db.auth, 'getUser');
  try {
    const missing = await handle(new Request('https://test/ib-ranked', {
      method: 'POST', body: JSON.stringify({ action: 'create', scenario: 0 }),
    }));
    expect(missing.status).toBe(401);
    expect(auth).not.toHaveBeenCalled();
    for (const rejected of [
      { data: { user: null }, error: { status: 401, message: 'Invalid JWT' } },
      { data: { user: { ...user, is_anonymous: true } }, error: null },
      { data: { user: { ...user, identities: [{ provider: 'email' }] } }, error: null },
    ]) {
      auth.mockResolvedValueOnce(rejected as never);
      expect((await request({ action: 'create', scenario: 0 })).status).toBe(401);
    }
    expect(auth).toHaveBeenCalledWith('token');
    expect(calls).toHaveLength(0);
  } finally { auth.mockRestore(); }
});

test('Edge handler keeps transient database errors retryable and malformed input permanent', async () => {
  fixtures['rpc:ib_ranked_overview'] = { data: null, error: { code: '08006', message: 'Connection unavailable' } };
  expect((await request({ action: 'me' })).status).toBe(503);
  expect((await request(null)).status).toBe(400);
  user.is_anonymous = true;
  expect((await request({ action: 'me' })).status).toBe(401);
});

test('Edge retry checks persisted turns in SQL rather than comparing reordered JSON object keys', async () => {
  const res = await request({ action: 'turn', id: 'ranked', index: 0, turn: { seat: 1, commands: [{ type: 'move', ids: ['unit'], to: { col: 1, row: 1 } }], fingerprint: '12345678' } });
  expect(res.status).toBe(200);
  expect(calls).toHaveLength(1);
  expect(calls[0]!.op).toBe('turn');
  expect(calls[0]!.payload).toEqual({ index: 0, commands: [{ type: 'move', ids: ['unit'], to: { col: 1, row: 1 } }], fingerprint: '12345678' });
});

test('Edge resolves expiry and refuses to acknowledge an unpersisted turn', async () => {
  fixtures.ib_matches = { data: { ...match, turn_count: 0, last_move_at: '2020-01-01T00:00:00Z' }, error: null };
  fixtures.ib_turns = { data: null, error: null };
  const res = await request({ action: 'turn', id: 'ranked', index: 0, turn: { seat: 1, commands: [{ type: 'endTurn' }], fingerprint: '12345678' } });
  expect(res.status).toBe(409);
  expect(calls).toHaveLength(1);
});

test('Edge distinguishes Google transport failures from rejected authorization codes', async () => {
  globalThis.fetch = (async () => new Response('{}', { status: 503 })) as unknown as typeof fetch;
  expect((await request({ action: 'profile', serverAuthCode: 'short-lived-code' })).status).toBe(503);
  globalThis.fetch = (async () => new Response('{}', { status: 400 })) as unknown as typeof fetch;
  expect((await request({ action: 'profile', serverAuthCode: 'short-lived-code' })).status).toBe(400);
});

test('Edge binds only the Google-verified application player and exposes public profile fields', async () => {
  const urls: string[] = [];
  globalThis.fetch = (async (url: string) => {
    urls.push(url);
    return Response.json(url.endsWith('/token') ? { access_token: 'google-access-token' }
      : url.endsWith('/verify') ? { player_id: 'verified-pgs-player' }
      : { playerId: 'verified-pgs-player', displayName: 'Play Games Name', avatarImageUrl: 'https://lh3.googleusercontent.com/a/pic' });
  }) as unknown as typeof fetch;
  const res = await request({ action: 'profile', serverAuthCode: 'short-lived-code', playerId: 'forged-player', displayName: 'forged-name' });
  expect(res.status).toBe(200);
  expect(urls).toEqual(['https://oauth2.googleapis.com/token', 'https://games.googleapis.com/games/v1/applications/test-config/verify', 'https://games.googleapis.com/games/v1/players/me']);
  expect(calls[0]).toEqual({ actor: user.id, pgs_id: 'verified-pgs-player', pgs_name: 'Play Games Name' });
  // The picture is saved separately; a database without its column (no row back) still answers with the profile.
  expect(calls[1]).toEqual({ update: 'ib_ranked_profiles', values: { avatar_url: 'https://lh3.googleusercontent.com/a/pic' } });
  expect(await res.json()).toEqual({ profile: { display_name: 'Play Games Name', rating: 1200, games: 0, wins: 0, losses: 0 } });
  calls.length = 0;
  // Pictures hosted anywhere but Google are dropped.
  globalThis.fetch = (async (url: string) => Response.json(url.endsWith('/token') ? { access_token: 'token' }
    : url.endsWith('/verify') ? { player_id: 'verified' } : { playerId: 'verified', displayName: 'Name', avatarImageUrl: 'https://evil.example/pic' })) as unknown as typeof fetch;
  fixtures.ib_ranked_profiles = { data: { display_name: 'Name', avatar_url: null, rating: 1200, games: 0, wins: 0, losses: 0, player: user.id }, error: null };
  expect((await request({ action: 'profile', serverAuthCode: 'short-lived-code' })).status).toBe(200);
  expect(calls[1]).toEqual({ update: 'ib_ranked_profiles', values: { avatar_url: null } });
  calls.length = 0;
  globalThis.fetch = (async (url: string) => Response.json(url.endsWith('/token') ? { access_token: 'token' }
    : url.endsWith('/verify') ? { player_id: 'verified' } : { playerId: 'mismatch', displayName: 'Name' })) as unknown as typeof fetch;
  expect((await request({ action: 'profile', serverAuthCode: 'short-lived-code' })).status).toBe(400);
  expect(calls).toHaveLength(0);
});

test('Edge serves ladder read models for the signed-in player only', async () => {
  const overview = { profile: { display_name: 'Me', rating: 1220, rank: 1 }, matches: [], history: [] };
  fixtures['rpc:ib_ranked_overview'] = { data: overview, error: null };
  const me = await request({ action: 'me', actor: 'someone-else' });
  expect(await me.json()).toEqual(overview);
  // Seating AI commanders first, then the caller's own overview.
  expect(calls).toEqual([{}, { actor: user.id }]);
  calls.length = 0;
  fixtures['rpc:ib_ranked_leaderboard'] = { data: { players: [], you: null }, error: null };
  expect(await (await request({ action: 'leaderboard' })).json()).toEqual({ players: [], you: null });
  expect(calls).toEqual([{ actor: user.id }]);
});

test('Edge battle view validates the invite and refuses non-participants', async () => {
  expect((await request({ action: 'match', id: '../etc' })).status).toBe(400);
  expect(calls).toHaveLength(0);
  fixtures['rpc:ib_ranked_match_view'] = { data: null, error: null };
  const refused = await request({ action: 'match', id: 'abcdef' });
  expect(refused.status).toBe(400);
  expect(await refused.json()).toEqual({ error: 'Not your match' });
  const battle = { seat: 1, status: 'active', opponent: { display_name: 'Rival', rating: 1250 }, stakes: { win: 22, loss: -18 }, result: null };
  fixtures['rpc:ib_ranked_match_view'] = { data: battle, error: null };
  expect(await (await request({ action: 'match', id: 'abcdef' })).json()).toEqual({ battle });
  expect(calls.at(-1)).toEqual({ actor: user.id, m_id: 'abcdef' });
});

test('Edge tells clients on another rules version to update; reads work on any version', async () => {
  const turn = { action: 'turn', id: 'ranked', index: 1, turn: { seat: 2, commands: [{ type: 'endTurn' }], fingerprint: '12345678' } };
  for (const rules of [RULES_VERSION - 1, RULES_VERSION + 1]) {
    for (const action of ['matchmake', 'join', 'commit', 'reveal', 'turn']) {
      const res = await request({ ...turn, action, scenario: 0, rules });
      expect(res.status).toBe(426);
      expect((await res.json()).error).toContain('update the app');
    }
  }
  expect(calls).toHaveLength(0);
  // Clients from before versioning send no version and played rules 1.
  expect((await request({ ...turn, action: 'commit', seat: 2, commitHash: 'a'.repeat(64), rules: undefined })).status).toBe(Number(RULES_VERSION) === 1 ? 200 : 426);
  fixtures['rpc:ib_ranked_leaderboard'] = { data: { players: [], you: null }, error: null };
  expect((await request({ action: 'leaderboard', rules: undefined })).status).toBe(200);
});

test('Edge refuses ranked invites and taking a seat by code, from any app version', async () => {
  for (const rules of [RULES_VERSION, RULES_VERSION - 1]) {
    const res = await request({ action: 'create', scenario: 0, rules });
    expect(res.status).toBe(403);
    expect((await res.json()).error).toContain('random opponents');
  }
  fixtures.ib_matches = { data: { ...match, host_player: 'host', guest_player: null, status: 'open', matchmaking: true }, error: null };
  expect((await request({ action: 'join', id: 'ranked' })).status).toBe(403);
  // Even on other rules a stranger cannot void someone else's waiting battle.
  fixtures.ib_matches = { data: { ...match, host_player: 'host', guest_player: null, status: 'open', initial_state: { rules: RULES_VERSION + 1 } }, error: null };
  expect((await request({ action: 'join', id: 'ranked' })).status).toBe(403);
  expect(calls).toHaveLength(0);
  // Players still reopen their own battles.
  fixtures.ib_matches = { data: match, error: null };
  expect((await request({ action: 'join', id: 'ranked' })).status).toBe(200);
  expect(calls.at(-1)).toMatchObject({ op: 'join', actor: user.id });
});

test('Edge replaces a reused waiting battle from other rules with a fresh one', async () => {
  let created = 0;
  const rpc = db.rpc;
  db.rpc = async (_name: string, args: Record<string, unknown>) => {
    calls.push(args);
    created++;
    return { data: { ...match, id: `room0${created}`, status: 'open', initial_state: { rules: created === 1 ? RULES_VERSION + 1 : RULES_VERSION } }, error: null };
  };
  try {
    const res = await request({ action: 'matchmake' });
    expect(res.status).toBe(200);
    expect((await res.json()).match.id).toBe('room02');
    expect(calls.filter(c => c.update)).toEqual([{ update: 'ib_matches', values: { status: 'abandoned' } }]);
  } finally { db.rpc = rpc; }
});

test('Edge voids a match from other rules instead of replaying it, with no rating change', async () => {
  // The stamp lives in the immutable initial state; a match without one counts as rules 1.
  const old = { ...match, guest_player: user.id, host_player: 'host', initial_state: { rules: RULES_VERSION + 1 } };
  fixtures.ib_matches = { data: old, error: null };
  const res = await request({ action: 'turn', id: 'ranked', index: 1, turn: { seat: 2, commands: [{ type: 'endTurn' }], fingerprint: '12345678' } });
  expect(res.status).toBe(409);
  expect((await res.json()).error).toContain('can\'t be continued');
  expect(calls).toEqual([{ update: 'ib_matches', values: { status: 'abandoned' } }]);
  for (const action of ['join', 'commit']) expect((await request({ action, id: 'ranked', seat: 2, commitHash: 'a'.repeat(64) })).status).toBe(409);
  // Leaving such a battle succeeds without a rated resignation.
  calls.length = 0;
  expect((await request({ action: 'resign', id: 'ranked' })).status).toBe(200);
  expect(calls.some(c => c.op)).toBe(false);
  // Someone else's battle is left alone.
  fixtures.ib_matches = { data: { ...old, guest_player: 'other' }, error: null };
  calls.length = 0;
  await request({ action: 'commit', id: 'ranked', seat: 2, commitHash: 'a'.repeat(64) });
  expect(calls.some(c => c.update)).toBe(false);
});

test('Edge matchmaking draws a map and states the rules version for pairing', async () => {
  const res = await request({ action: 'matchmake' });
  expect(res.status).toBe(200);
  expect((await res.json()).match.id).toBe(match.id);
  const args = calls.at(-1) as { actor: string; m_id: string; payload: { rules: number; scenario: number; initial: { rules?: number } } };
  expect(args.actor).toBe(user.id);
  expect(args.m_id).toMatch(/^[a-z2-9]{6}$/);
  expect(args.payload.rules).toBe(RULES_VERSION);
  expect([0, 1, 2]).toContain(args.payload.scenario);
  expect(args.payload.initial.rules ?? 1).toBe(RULES_VERSION);
  expect((await request({ action: 'matchmake', rules: RULES_VERSION + 1 })).status).toBe(426);
});

test('Edge cancel withdraws only the host\'s own room, never through a rated resignation', async () => {
  fixtures.ib_matches = { data: { ...match, status: 'open', guest_player: null }, error: null };
  const res = await request({ action: 'cancel', id: 'ranked' });
  expect(res.status).toBe(200);
  expect(calls).toEqual([{ update: 'ib_matches', values: { status: 'abandoned' } }]);
  calls.length = 0;
  fixtures.ib_matches = { data: { ...match, host_player: 'host', guest_player: user.id }, error: null };
  expect((await request({ action: 'cancel', id: 'ranked' })).status).toBe(400);
  expect(calls).toEqual([]);
});

const bot = '00000000-0000-4000-8000-00000000a102';
const botSeat = { player: bot, difficulty: 'veteran' };
const seed = (digit: string) => `${'cd'.repeat(16)}${digit}${'0'.repeat(31)}`;
const mutations = () => calls.filter(c => c.op) as Array<{ op: string; actor: string; m_id: string; payload: Record<string, unknown> }>;

test('Edge AI commander commits after its opponent and reveals only after they have, with a secret but repeatable commitment', async () => {
  const initial = rankedInitialState(0);
  fixtures.ib_matches = { data: { ...match, guest_player: bot, turn_count: 0, initial_state: initial }, error: null };
  fixtures.ib_ranked_bots = { data: botSeat, error: null };
  // Nobody has committed yet: the AI waits, so its formation can never inform the player's.
  fixtures.ib_deployments = { data: [], error: null };
  fixtures['rpc:ib_ranked_match_view'] = { data: { seat: 1, status: 'active', opponent: { display_name: 'Old Guard (AI)', bot: true } }, error: null };
  await request({ action: 'match', id: 'ranked' });
  expect(mutations()).toHaveLength(0);
  fixtures.ib_deployments = { data: [{ seat: 1, player: user.id, commit_hash: 'a'.repeat(64), formation: null }], error: null };
  expect((await request({ action: 'commit', id: 'ranked', seat: 1, commitHash: 'a'.repeat(64) })).status).toBe(200);
  const [own, commit, early] = mutations();
  expect(own).toMatchObject({ op: 'commit', actor: user.id });
  expect(commit).toMatchObject({ op: 'commit', actor: bot, m_id: 'ranked', payload: { seat: 2 } });
  // Sealed but not shown: nobody can look at it and then decline to reveal their own.
  expect(early).toBeUndefined();
  calls.length = 0;
  fixtures.ib_deployments = { data: [{ seat: 1, commit_hash: 'a'.repeat(64), formation: null }, { seat: 2, commit_hash: commit!.payload.commitHash, formation: null }], error: null };
  await request({ action: 'match', id: 'ranked' });
  expect(mutations()).toHaveLength(0);
  // The player's reveal brings the AI's, matching its commitment.
  calls.length = 0;
  const player = await rankedBotDeployment(initial, 1, seed('0'));
  fixtures.ib_deployments = { data: [{ seat: 1, commit_hash: player.commitHash, formation: player.formation }, { seat: 2, commit_hash: commit!.payload.commitHash, formation: null }], error: null };
  expect((await request({ action: 'reveal', id: 'ranked', seat: 1, formation: player.formation, salt: player.salt })).status).toBe(200);
  const [ownReveal, reveal] = mutations();
  expect(ownReveal).toMatchObject({ op: 'reveal', actor: user.id });
  expect(reveal).toMatchObject({ op: 'reveal', actor: bot, m_id: 'ranked' });
  expect(await verifyFormation(reveal!.payload.formation, reveal!.payload.salt, commit!.payload.commitHash as string)).toBe(true);
  // A retry reveals the same formation without committing again.
  calls.length = 0;
  await request({ action: 'match', id: 'ranked' });
  expect(mutations()).toEqual([reveal!]);
});

test('Edge AI commander answers a turn with one the referee accepts', async () => {
  const initial = rankedInitialState(1);
  const blue = (await rankedBotDeployment(initial, 1, seed('0'))).formation;
  const red = (await rankedBotDeployment(initial, 2, seed('1'))).formation;
  const opening = rankedBotTurn(battleStart(initial, blue, red), 'recruit', seed('2'));
  fixtures.ib_matches = { data: { ...match, guest_player: bot, turn_count: 1, initial_state: initial }, error: null };
  fixtures.ib_ranked_bots = { data: botSeat, error: null };
  fixtures.ib_deployments = { data: [{ seat: 1, formation: blue }, { seat: 2, formation: red }], error: null };
  fixtures.ib_turns = { data: [opening], error: null };
  fixtures['rpc:ib_ranked_match_view'] = { data: { seat: 1, status: 'active', opponent: { display_name: 'Old Guard (AI)', bot: true } }, error: null };
  await request({ action: 'match', id: 'ranked' });
  const [turn] = mutations();
  expect(turn).toMatchObject({ op: 'turn', actor: bot, m_id: 'ranked', payload: { index: 1 } });
  const answer = { seat: 2 as const, commands: turn!.payload.commands as never, fingerprint: turn!.payload.fingerprint as string };
  expect(turn!.payload.winner).toBe(refereeTurn(initial, blue, red, [opening], answer).winner);
  // Not its move: nothing happens.
  calls.length = 0;
  fixtures.ib_matches = { data: { ...match, guest_player: bot, turn_count: 2, initial_state: initial }, error: null };
  await request({ action: 'match', id: 'ranked' });
  expect(mutations()).toHaveLength(0);
});
