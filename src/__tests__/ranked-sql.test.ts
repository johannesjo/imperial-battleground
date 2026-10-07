// Run explicitly with IB_RANKED_SQL_TEST=1 bun test src/__tests__/ranked-sql.test.ts.
// Uses a disposable local PostgreSQL container, with no ports, network or host mounts.
// Without Docker, IB_RANKED_PG_URL=postgresql://postgres@localhost:5432/postgres uses a scratch
// database on an existing local PostgreSQL 16 server instead; it is dropped afterwards.
import { afterAll, beforeAll, expect, test } from 'bun:test';

const server = process.env.IB_RANKED_PG_URL;
const enabled = process.env.IB_RANKED_SQL_TEST === '1' || !!server;
const name = `ib-ranked-test-${process.pid}`;
const database = `ib_ranked_test_${process.pid}`;
// Quiet mode: command tags such as SET would otherwise precede query output.
const psql = (...target: string[]) => ['psql', ...target, '-v', 'ON_ERROR_STOP=1', '-At', '-q'];
const scratchUrl = () => { const url = new URL(server!); url.pathname = `/${database}`; return url.toString(); };
const host = '11111111-1111-1111-1111-111111111111';
const guest = '22222222-2222-2222-2222-222222222222';
const sql = async (query: string, fail = false) => {
  const command = server ? psql(scratchUrl()) : ['docker', 'exec', '-i', name, ...psql('-U', 'postgres')];
  const proc = Bun.spawn(command, { stdin: new Blob([query]), stdout: 'pipe', stderr: 'pipe' });
  const [output, error, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  if (fail) { expect(code).not.toBe(0); return error; }
  if (code) throw new Error(error);
  return output.trim();
};
const service = (q: string) => `set request.jwt.claim.role='service_role'; ${q}`;
const client = (q: string) => `set role authenticated; set request.jwt.claim.role='authenticated'; set request.jwt.claim.sub='${host}'; ${q}`;
const mutate = (op: string, actor: string, id: string, payload = '{}') => `select (public.ib_ranked_mutate('${op}','${actor}','${id}','${payload}'::jsonb)).status;`;

async function admin(query: string) {
  const proc = Bun.spawn(psql(server!), { stdin: new Blob([query]), stdout: 'pipe', stderr: 'pipe' });
  if (await proc.exited) throw new Error(await new Response(proc.stderr).text());
}

beforeAll(async () => {
  if (!enabled) return;
  if (server) {
    // Roles are cluster-wide; create them once and reuse them across runs.
    await admin(`do $$ begin
        if not exists (select from pg_roles where rolname = 'anon') then create role anon; end if;
        if not exists (select from pg_roles where rolname = 'authenticated') then create role authenticated; end if;
        if not exists (select from pg_roles where rolname = 'service_role') then create role service_role bypassrls; end if;
      end $$; create database ${database};`);
  } else await startContainer();
  await sql(`create schema auth;
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    create function auth.role() returns text language sql stable as $$ select current_setting('request.jwt.claim.role',true) $$;
    grant usage on schema auth,public to authenticated,anon,service_role;
    create publication supabase_realtime;`);
  for (const migration of ['0001_online_matches', '0002_ranked_matches', '0003_ranked_ladder']) await sql(await Bun.file(`supabase/migrations/${migration}.sql`).text());
  await sql(`grant select,insert,update,delete on all tables in schema public to authenticated,service_role;
    revoke all on public.ib_ranked_profiles,public.ib_ranked_results from authenticated;
    select public.ib_ranked_profile('${host}','pgs-host','Host');
    select public.ib_ranked_profile('${guest}','pgs-guest','Guest');`);
}, 15000);
afterAll(async () => {
  if (!enabled) return;
  if (server) await admin(`drop database if exists ${database} with (force);`);
  else await Bun.spawn(['docker', 'rm', '-f', name], { stdout: 'ignore', stderr: 'ignore' }).exited;
});

async function startContainer() {
  const p = Bun.spawn(['docker', 'run', '--rm', '--detach', '--network', 'none', '--name', name, '-e', 'POSTGRES_PASSWORD=local-test-only', 'postgres:16-alpine'], { stdout: 'pipe', stderr: 'pipe' });
  if (await p.exited) throw new Error(await new Response(p.stderr).text());
  for (let i = 0; i < 50; i++) {
    const ready = Bun.spawn(['docker', 'exec', name, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres'], { stdout: 'ignore', stderr: 'ignore' });
    if (!await ready.exited) break;
    await Bun.sleep(100);
  }
  await sql('create role anon; create role authenticated; create role service_role bypassrls;');
}

(enabled ? test : test.skip)('ranked writes cannot bypass service authority; casual invites still work', async () => {
  const error = await sql(client(`insert into public.ib_matches(id,host_player,scenario,initial_state,ranked) values('abcdef','${host}',0,'{}',true);`), true);
  expect(error).toContain('require the referee');
  await sql(client(`insert into public.ib_matches(id,host_player,scenario,initial_state) values('casual','${host}',0,'{}');`));
  expect(await sql(client(`update public.ib_matches set ranked=true where id='casual';`), true)).toContain('immutable');
  await sql(service(mutate('create', host, 'ranked', '{"scenario":0,"initial":{}}')));
  await sql(service(mutate('create', host, 'second', '{"scenario":0,"initial":{}}')));
  expect(await sql(`select count(*) from public.ib_matches where ranked;`)).toBe('1');
  expect(await sql(`select public.ib_ranked_profile('${guest}','pgs-host','Impostor');`, true)).toContain('another Play Games profile');
  expect(await sql(client(`set request.jwt.claim.sub='${guest}'; select public.ib_join_match('ranked');`), true)).toContain('referee');
  expect(await sql(client(`update public.ib_matches set status='abandoned' where id='ranked';`), true)).toContain('referee');
  expect(await sql(client(mutate('join', guest, 'ranked')), true)).toContain('permission denied');
  expect(await sql(service(mutate('join', guest, 'ranked')))).toContain('active');
  expect(await sql(client(`insert into public.ib_deployments(match_id,seat,player,commit_hash) values('ranked',1,'${host}',repeat('a',64));`), true)).toContain('referee');
  expect(await sql(client(`select * from public.ib_ranked_profiles;`), true)).toContain('permission denied');
  const casualGuest = `set role authenticated; set request.jwt.claim.role='authenticated'; set request.jwt.claim.sub='${guest}'; select status from public.ib_join_match('casual');`;
  expect(await sql(casualGuest)).toContain('active');
});

(enabled ? test : test.skip)('turn persistence is ordered and retries award Elo exactly once', async () => {
  for (const [actor, seat] of [[host, 1], [guest, 2]] as const) await sql(service(mutate('commit', actor, 'ranked', JSON.stringify({ seat, commitHash: 'a'.repeat(64) }))));
  expect(await sql(service(mutate('commit', host, 'ranked', JSON.stringify({ seat: 1, commitHash: 'b'.repeat(64) }))), true)).toContain('already exists');
  await sql(service(mutate('reveal', host, 'ranked', '{"formation":[{"id":"blue","col":0}],"salt":"1234567890123456"}')));
  await sql(service(mutate('reveal', guest, 'ranked', '{"formation":[{"id":"red","col":0}],"salt":"1234567890123456"}')));
  const payload = '{"index":0,"commands":[{"type":"endTurn"}],"fingerprint":"12345678","winner":null}';
  expect(await sql(service(mutate('turn', guest, 'ranked', payload)), true)).toContain('Turn changed');
  await sql(service(mutate('turn', host, 'ranked', payload)));
  await sql(service(mutate('turn', host, 'ranked', payload)));
  expect(await sql('select turn_count from public.ib_matches where id=\'ranked\';')).toBe('1');
  await sql(service(mutate('resign', guest, 'ranked')));
  await sql(service(mutate('resign', guest, 'ranked')));
  await sql(service(mutate('turn', host, 'ranked', payload)));
  expect(await sql(service(mutate('turn', guest, 'ranked', '{"index":1,"commands":[{"type":"endTurn"}],"fingerprint":"12345678"}')), true)).toContain('finished');
  expect(await sql(service(mutate('turn', host, 'ranked', '{"index":0,"commands":[{"type":"attack"}],"fingerprint":"12345678"}')), true)).toContain('Conflicting turn');
  // First rated games are provisional (K=40): an even battle moves both sides by 20.
  expect(await sql('select rating || \',\' || games || \',\' || wins || \',\' || peak_rating from public.ib_ranked_profiles order by player;')).toBe('1220,1,1,1220\n1180,1,0,1200');
  expect(await sql('select count(*) from public.ib_ranked_results;')).toBe('1');
  expect(await sql(`select rating_delta || ',' || guest_delta || ',' || scenario from public.ib_ranked_results;`)).toBe('20,-20,0');
});

(enabled ? test : test.skip)('expiry awards the idle turn loss; profile deletion purges data and retains opponent scores', async () => {
  await sql(service(mutate('create', host, 'expire', '{"scenario":0,"initial":{}}')));
  await sql(service(mutate('join', guest, 'expire')));
  for (const [actor, seat] of [[host, 1], [guest, 2]] as const) await sql(service(mutate('commit', actor, 'expire', JSON.stringify({ seat, commitHash: 'a'.repeat(64) }))));
  for (const actor of [host, guest]) await sql(service(mutate('reveal', actor, 'expire', '{"formation":[{"id":"unit","col":0}],"salt":"1234567890123456"}')));
  await sql(service(`update public.ib_matches set last_move_at=now()-interval '15 days' where id='expire';`));
  await sql(service(mutate('turn', host, 'expire', '{"index":0}')));
  expect(await sql(`select status from public.ib_matches where id='expire';`)).toBe('guest_won');
  expect(await sql(`select turn_count from public.ib_matches where id='expire';`)).toBe('0');
  await sql(service(mutate('create', host, 'oldinv', '{"scenario":1,"initial":{}}')));
  await sql(service(`update public.ib_matches set last_move_at=now()-interval '15 days' where id='oldinv';`));
  expect(await sql(service(mutate('join', guest, 'oldinv')), true)).toContain('expired');
  await sql(service('select public.ib_expire_abandoned_matches();'));
  expect(await sql(`select games from public.ib_ranked_profiles where player='${guest}';`)).toBe('2');
  await sql(service(`select public.ib_ranked_delete_profile('${host}');`));
  expect(await sql(`select count(*) from public.ib_matches where ranked;`)).toBe('0');
  expect(await sql(`select count(*) from public.ib_ranked_profiles where player='${host}';`)).toBe('0');
  expect(await sql(`select count(*) from public.ib_ranked_results where host_player is not null;`)).toBe('0');
  expect(await sql(`select games from public.ib_ranked_profiles where player='${guest}';`)).toBe('2');
});

(enabled ? test : test.skip)('Elo uses a provisional K for the first ten rated games', async () => {
  expect(await sql('select public.ib_ranked_delta(1200,1200,0,1), public.ib_ranked_delta(1200,1200,9,0), public.ib_ranked_delta(1200,1200,10,1), public.ib_ranked_delta(1400,1200,20,1), public.ib_ranked_delta(1200,1400,20,1);'))
    .toBe('20|-20|16|8|24');
  expect(await sql(client('select public.ib_ranked_overview(auth.uid());'), true)).toContain('permission denied');
});

(enabled ? test : test.skip)('ladder read models show whose move it is, stakes, results, history and rank', async () => {
  const alba = '33333333-3333-3333-3333-333333333333', brune = '44444444-4444-4444-4444-444444444444';
  await sql(`select public.ib_ranked_profile('${alba}','pgs-alba','Alba'); select public.ib_ranked_profile('${brune}','pgs-brune','Brune');`);
  const json = async (q: string) => JSON.parse(await sql(service(`select coalesce(${q}, 'null'::jsonb);`)));
  const battle = async (actor: string) => (await json(`public.ib_ranked_overview('${actor}')`)).matches[0];
  const view = (actor: string) => json(`public.ib_ranked_match_view('${actor}','ladder')`);
  await sql(service(mutate('create', alba, 'ladder', '{"scenario":2,"initial":{}}')));
  expect(await battle(alba)).toMatchObject({ id: 'ladder', scenario: 2, seat: 1, state: 'invite', opponent: null, delta: null });
  expect(await view(alba)).toMatchObject({ seat: 1, opponent: null, stakes: null, result: null });
  expect(await view(brune)).toBeNull();
  await sql(service(mutate('join', brune, 'ladder')));
  expect(await battle(alba)).toMatchObject({ state: 'your_turn', deploying: true,
    opponent: { display_name: 'Brune', rating: 1200, provisional: true, rank: null, you: false } });
  const commit = (actor: string, seat: number) => sql(service(mutate('commit', actor, 'ladder', JSON.stringify({ seat, commitHash: 'a'.repeat(64) }))));
  const reveal = (actor: string) => sql(service(mutate('reveal', actor, 'ladder', '{"formation":[{"id":"unit","col":0}],"salt":"1234567890123456"}')));
  await commit(alba, 1);
  expect([(await battle(alba)).state, (await battle(brune)).state]).toEqual(['their_turn', 'your_turn']);
  await commit(brune, 2);
  expect([(await battle(alba)).state, (await battle(brune)).state]).toEqual(['your_turn', 'your_turn']);
  await reveal(alba);
  expect([(await battle(alba)).state, (await battle(brune)).state]).toEqual(['their_turn', 'your_turn']);
  await reveal(brune);
  expect(await battle(alba)).toMatchObject({ state: 'your_turn', deploying: false, turn_count: 0 });
  expect((await view(alba)).stakes).toEqual({ win: 20, loss: -20 });
  await sql(service(mutate('turn', alba, 'ladder', '{"index":0,"commands":[{"type":"endTurn"}],"fingerprint":"12345678"}')));
  expect([(await battle(alba)).state, (await battle(brune)).state]).toEqual(['their_turn', 'your_turn']);
  await sql(service(mutate('resign', alba, 'ladder')));
  expect(await view(alba)).toMatchObject({ status: 'guest_won', stakes: null, result: { won: false, reason: 'resign', delta: -20, rating: 1180 } });
  const overview = await json(`public.ib_ranked_overview('${brune}')`);
  expect(overview.matches).toEqual([]);
  expect(overview.profile).toMatchObject({ display_name: 'Brune', rating: 1220, peak_rating: 1220, games: 1, wins: 1, rank: 1, you: true });
  expect(overview.history).toEqual([expect.objectContaining({ match_id: 'ladder', scenario: 2, won: true, delta: 20, opponent: 'Alba', reason: 'resign' })]);
  expect(JSON.stringify(overview)).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/);
  // The earlier tests leave Guest at 1202 after an underdog win; their deleted opponent no longer appears.
  const board = await json(`public.ib_ranked_leaderboard('${alba}')`);
  expect(board.players.map((p: { display_name: string; rank: number; you: boolean }) => [p.display_name, p.rank, p.you]))
    .toEqual([['Brune', 1, false], ['Guest', 2, false], ['Alba', 3, true]]);
  expect(board.you).toMatchObject({ display_name: 'Alba', rank: 3 });
  expect((await json(`public.ib_ranked_overview('${guest}')`)).history.map((h: { opponent: string | null; won: boolean }) => [h.opponent, h.won]))
    .toEqual([[null, true], [null, false]]);
});
