// Run explicitly with IB_RANKED_SQL_TEST=1 bun test src/__tests__/ranked-sql.test.ts.
// Uses a disposable local PostgreSQL container, with no ports, network or host mounts.
// Without Docker, IB_RANKED_PG_URL=postgresql://postgres@localhost:5432/postgres uses a scratch
// database on an existing local PostgreSQL 16 server instead; it is dropped afterwards.
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { chmod, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const server = process.env.IB_RANKED_PG_URL;
const enabled = process.env.IB_RANKED_SQL_TEST === '1' || !!server;
const name = `ib-ranked-test-${process.pid}`;
const database = `ib_ranked_test_${process.pid}`;
// Quiet mode: command tags such as SET would otherwise precede query output.
const psql = (...target: string[]) => ['psql', ...target, '-v', 'ON_ERROR_STOP=1', '-At', '-q'];
const scratchUrl = () => { const url = new URL(server!); url.pathname = `/${database}`; return url.toString(); };
const host = '11111111-1111-1111-1111-111111111111';
// Rated before 0003 against an opponent who has since deleted their profile: 1200 → 1216 → 1196 → 1176.
const veteran = '55555555-5555-5555-5555-555555555555';
// Only ever lost before 0003 (1200 → 1184): their peak is still the 1200 start.
const underdog = '55555555-0000-0000-0000-000000000000';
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
    create publication supabase_realtime;
    -- Like Supabase: new functions are executable by API roles unless a migration revokes them.
    alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
    -- Stand-ins for Supabase's Vault and pg_net (0013): requests are recorded instead of sent.
    create schema vault;
    create table vault.decrypted_secrets (name text primary key, decrypted_secret text);
    create schema net;
    create table net.calls (id bigserial primary key, url text, body jsonb, headers jsonb);
    create function net.http_post(url text, body jsonb default '{}', params jsonb default '{}', headers jsonb default '{}', timeout_milliseconds int default 5000)
      returns bigint language sql as $$ insert into net.calls(url, body, headers) values (url, body, headers) returning id $$;`);
  for (const migration of ['0001_online_matches', '0002_ranked_matches']) await sql(await Bun.file(`supabase/migrations/${migration}.sql`).text());
  await sql(`insert into public.ib_ranked_profiles(player,pgs_player_id,display_name,rating,games,wins,losses) values('${veteran}','pgs-veteran','Veteran',1176,3,1,2),
      ('${underdog}','pgs-underdog','Underdog',1184,1,0,1);
    insert into public.ib_ranked_results(match_id,host_player,guest_player,winner,rating_delta,reason,finished_at) values
      ('vetaaa','${veteran}',null,1,16,'battle',now()-interval '3 days'),
      ('vetbbb',null,'${veteran}',1,20,'battle',now()-interval '2 days'),
      ('vetccc','${veteran}',null,2,-20,'timeout',now()-interval '1 day'),
      ('vetddd',null,'${underdog}',1,16,'battle',now()-interval '1 day');`);
  for (const migration of ['0003_ranked_ladder', '0004_harden_functions', '0005_drop_stale_seat_helper', '0006_horde_daily', '0008_ranked_matchmaking', '0009_ranked_bots', '0010_ranked_bot_ratings', '0011_seal_before_join', '0012_player_identity', '0013_turn_alerts', '0014_horde_daily_retries']) await sql(`begin; ${await Bun.file(`supabase/migrations/${migration}.sql`).text()} commit;`);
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

test.skipIf(!enabled)('migration runner: dry run, fresh setup, repeat runs, checksums and rollback', async () => {
  const runner = resolve('scripts/apply-migrations.ts');
  const workspace = await mkdtemp(join(tmpdir(), 'ib-migrations-'));
  const runnerDatabase = `ib_migrations_test_${process.pid}`;
  const url = new URL(server || 'postgresql://postgres@localhost/postgres');
  url.pathname = `/${runnerDatabase}`;
  const migrationDir = join(workspace, 'supabase/migrations');
  const env: NodeJS.ProcessEnv = { ...process.env, SUPABASE_DB_URL: url.toString() };
  const query = async (text: string) => {
    const command = server ? psql(url.toString()) : ['docker', 'exec', '-i', name, ...psql('-U', 'postgres', '-d', runnerDatabase)];
    const proc = Bun.spawn(command, { stdin: new Blob([text]), stdout: 'pipe', stderr: 'pipe' });
    const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    if (code) throw new Error(err);
    return out.trim();
  };
  const run = async (...args: string[]) => {
    const proc = Bun.spawn([process.execPath, runner, ...args], { cwd: workspace, env, stdout: 'pipe', stderr: 'pipe' });
    const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    return { out, err, code };
  };
  try {
    await sql(`create database ${runnerDatabase};`);
    await mkdir(migrationDir, { recursive: true });
    if (!server) {
      // Forward the real runner's psql calls into the existing isolated container.
      // No host PostgreSQL client, exposed port or production runner option is needed.
      const bin = join(workspace, 'bin');
      await mkdir(bin);
      await Bun.write(join(bin, 'psql'), `#!/bin/sh\nexec docker exec -i ${name} psql -U postgres -d ${runnerDatabase} "$@"\n`);
      await chmod(join(bin, 'psql'), 0o755);
      env.PATH = `${bin}:${process.env.PATH}`;
    }
    const first = join(migrationDir, '0001_first.sql');
    const original = 'create table public.runner_probe (value int); insert into public.runner_probe values (1);';
    await Bun.write(first, original);
    await Bun.write(join(migrationDir, '0002_second.sql'), 'insert into public.runner_probe values (2);');

    const preview = await run('--dry-run');
    expect(preview.code).toBe(0);
    expect(preview.out).toContain('Pending: 2 migration(s)');
    expect(await query("select to_regclass('ib_private.schema_migrations') is null, to_regclass('public.runner_probe') is null;")).toBe('t|t');

    const fresh = await run();
    expect(fresh.code).toBe(0);
    expect(fresh.out).toContain('Applied: 2 migration(s)');
    expect(await query('select string_agg(value::text, \',\' order by value) from public.runner_probe;')).toBe('1,2');
    expect(await query('select count(*), count(checksum) from ib_private.schema_migrations;')).toBe('2|2');
    const history = await query('select version, checksum, applied_at from ib_private.schema_migrations order by version;');

    const repeat = await run();
    expect(repeat.code).toBe(0);
    expect(repeat.out).toContain('Database is up to date');
    expect(await query('select count(*) from public.runner_probe;')).toBe('2');
    expect(await query('select version, checksum, applied_at from ib_private.schema_migrations order by version;')).toBe(history);

    await Bun.write(first, `${original}\n-- edited after application`);
    const changed = await run();
    expect(changed.code).not.toBe(0);
    expect(changed.err).toContain('0001_first.sql changed after it was applied');
    await Bun.write(first, original);

    const third = join(migrationDir, '0003_failure.sql');
    await Bun.write(third, 'create table public.runner_rollback (id int); insert into public.runner_probe values (3); select 1/0;');
    await Bun.write(join(migrationDir, '0004_later.sql'), 'insert into public.runner_probe values (4);');
    const failed = await run();
    expect(failed.code).not.toBe(0);
    expect(failed.err).toContain('0003_failure.sql failed and was rolled back');
    expect(await query("select to_regclass('public.runner_rollback') is null;")).toBe('t');
    expect(await query('select count(*) from public.runner_probe;')).toBe('2');
    expect(await query('select version, checksum, applied_at from ib_private.schema_migrations order by version;')).toBe(history);

    await Bun.write(third, 'insert into public.runner_probe values (3);');
    const retry = await run();
    expect(retry.code).toBe(0);
    expect(retry.out).toContain('Applied: 2 migration(s)');
    expect(await query('select string_agg(value::text, \',\' order by value) from public.runner_probe;')).toBe('1,2,3,4');
    expect(await query('select count(*) from ib_private.schema_migrations;')).toBe('4');
  } finally {
    try { await sql(`drop database if exists ${runnerDatabase} with (force);`); }
    finally { await rm(workspace, { recursive: true, force: true }); }
  }
}, 30000);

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

test.skipIf(!enabled)('a casual host can seal before the guest joins; only seated players commit', async () => {
  const as = (uid: string, q: string) => `set role authenticated; set request.jwt.claim.role='authenticated'; set request.jwt.claim.sub='${uid}'; ${q}`;
  const commit = (uid: string, seat: number) => `insert into public.ib_deployments(match_id,seat,player,commit_hash) values('sealed',${seat},'${uid}',repeat('a',64));`;
  await sql(as(host, `insert into public.ib_matches(id,host_player,scenario,initial_state) values('sealed','${host}',0,'{}');`));
  expect(await sql(as(guest, commit(guest, 2)), true)).toContain('row-level security');
  await sql(as(host, commit(host, 1)));
  expect(await sql(as(host, `update public.ib_deployments set formation='[]',salt='s' where match_id='sealed' and seat=1;`), true)).toContain('both formations');
  expect(await sql(as(guest, `select status from public.ib_join_match('sealed');`))).toContain('active');
  await sql(as(guest, commit(guest, 2)));
  await sql(as(host, `update public.ib_deployments set formation='[]',salt='s' where match_id='sealed' and seat=1;`));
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
  expect(await sql(`select rating || ',' || games || ',' || wins || ',' || peak_rating from public.ib_ranked_profiles where player in ('${host}','${guest}') order by player;`)).toBe('1220,1,1,1220\n1180,1,0,1200');
  expect(await sql(`select count(*) from public.ib_ranked_results where match_id='ranked';`)).toBe('1');
  expect(await sql(`select rating_delta || ',' || guest_delta || ',' || scenario from public.ib_ranked_results where match_id='ranked';`)).toBe('20,-20,0');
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
  expect(await sql(`select count(*) from public.ib_ranked_results where host_player is not null and match_id in ('ranked','expire');`)).toBe('0');
  expect(await sql(`select games from public.ib_ranked_profiles where player='${guest}';`)).toBe('2');
});

(enabled ? test : test.skip)('Elo uses a provisional K for the first ten rated games', async () => {
  expect(await sql('select public.ib_ranked_delta(1200,1200,0,1), public.ib_ranked_delta(1200,1200,9,0), public.ib_ranked_delta(1200,1200,10,1), public.ib_ranked_delta(1400,1200,20,1), public.ib_ranked_delta(1200,1400,20,1);'))
    .toBe('20|-20|16|8|24');
  for (const call of ['ib_ranked_overview(auth.uid())', 'ib_ranked_leaderboard(auth.uid())', `ib_ranked_match_view(auth.uid(),'ranked')`,
    'ib_ranked_k(0)', 'ib_ranked_delta(1200,1200,0,1)', `ib_ranked_card(null::public.ib_ranked_profiles,auth.uid())`,
    `ib_ranked_battle(null::public.ib_matches,auth.uid())`]) {
    expect(await sql(client(`select public.${call};`), true)).toContain('permission denied');
  }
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
    .toEqual([['Brune', 1, false], ['Guest', 2, false], ['Underdog', 3, false], ['Alba', 4, true], ['Veteran', 5, false]]);
  expect(board.you).toMatchObject({ display_name: 'Alba', rank: 4 });
  expect((await json(`public.ib_ranked_overview('${guest}')`)).history.map((h: { opponent: string | null; won: boolean }) => [h.opponent, h.won]))
    .toEqual([[null, true], [null, false]]);
});

(enabled ? test : test.skip)('0003 backfills results and peaks from ratings earned before it', async () => {
  expect(await sql(`select string_agg(match_id || ':' || guest_delta || ':' || coalesce(scenario::text, '-'), ',' order by match_id) from public.ib_ranked_results where match_id like 'vet%';`))
    .toBe('vetaaa:-16:-,vetbbb:-20:-,vetccc:20:-,vetddd:-16:-');
  expect(await sql(`select rating || ',' || peak_rating from public.ib_ranked_profiles where player in ('${veteran}','${underdog}') order by player;`)).toBe('1184,1200\n1176,1216');
  const history = JSON.parse(await sql(service(`select public.ib_ranked_overview('${veteran}');`))).history;
  expect(history.map((h: { match_id: string; delta: number; won: boolean; opponent: null }) => [h.match_id, h.delta, h.won, h.opponent]))
    .toEqual([['vetccc', -20, false, null], ['vetbbb', -20, false, null], ['vetaaa', 16, true, null]]);
});

(enabled ? test : test.skip)('a provisional player facing an established one moves further, and keeps their own delta', async () => {
  const pro = '66666666-6666-6666-6666-666666666666', rookie = '77777777-7777-7777-7777-777777777777';
  await sql(`select public.ib_ranked_profile('${pro}','pgs-pro','Pro'); select public.ib_ranked_profile('${rookie}','pgs-rookie','Rookie');
    update public.ib_ranked_profiles set rating=1300, peak_rating=1300, games=40, wins=25, losses=15 where player='${pro}';`);
  await sql(service(mutate('create', pro, 'mixedk', '{"scenario":0,"initial":{}}')));
  await sql(service(mutate('join', rookie, 'mixedk')));
  await sql(service(mutate('resign', pro, 'mixedk')));
  // Expected score for the 1300 player is 0.64: established K=32 loses 20; provisional K=40 gains 26.
  expect(await sql(`select rating_delta || ',' || guest_delta from public.ib_ranked_results where match_id='mixedk';`)).toBe('-20,26');
  expect(await sql(`select string_agg(display_name || ':' || rating || ':' || peak_rating, ',' order by display_name) from public.ib_ranked_profiles where player in ('${pro}','${rookie}');`))
    .toBe('Pro:1280:1300,Rookie:1226:1226');
});

(enabled ? test : test.skip)('idle battles past the limit are nobody\'s move and carry no stakes before the sweep', async () => {
  const one = '88888888-8888-8888-8888-888888888888', two = '99999999-9999-9999-9999-999999999999';
  await sql(`select public.ib_ranked_profile('${one}','pgs-one','One'); select public.ib_ranked_profile('${two}','pgs-two','Two');`);
  await sql(service(mutate('create', one, 'stavex', '{"scenario":0,"initial":{}}')));
  await sql(service(mutate('join', two, 'stavex')));
  await sql(service(mutate('commit', one, 'stavex', JSON.stringify({ seat: 1, commitHash: 'a'.repeat(64) }))));
  const battle = async () => JSON.parse(await sql(service(`select public.ib_ranked_overview('${two}');`))).matches[0];
  expect(await battle()).toMatchObject({ state: 'your_turn', deploying: true, sealed: false });
  await sql(service(`update public.ib_matches set last_move_at=now()-interval '15 days' where id='stavex';`));
  expect(await battle()).toMatchObject({ state: 'expired' });
  expect(JSON.parse(await sql(service(`select public.ib_ranked_match_view('${one}','stavex');`)))).toMatchObject({ expired: true, stakes: null, result: null });
  await sql(service('select public.ib_expire_abandoned_matches();'));
  expect(JSON.parse(await sql(service(`select public.ib_ranked_match_view('${one}','stavex');`)))).toMatchObject({ status: 'abandoned', expired: false, result: null });
});

(enabled ? test : test.skip)('a new ranked match cannot reuse the id of a rated match', async () => {
  const one = '88888888-8888-8888-8888-888888888888';
  // vetaaa's match row is gone, but its result remains.
  expect(await sql(service(mutate('create', one, 'vetaaa', '{"scenario":1,"initial":{}}')), true)).toContain('already used');
  // A client's direct insert is refused by the referee guard without revealing that the id was rated.
  const probe = await sql(client(`insert into public.ib_matches(id,host_player,scenario,initial_state,ranked) values('vetaaa','${host}',0,'{}',true);`), true);
  expect(probe).toContain('require the referee');
  expect(probe).not.toContain('already used');
});

(enabled ? test : test.skip)('hardened functions: casual play still works for clients, helpers are off the API', async () => {
  const as = (who: string, q: string) => `set role authenticated; set request.jwt.claim.role='authenticated'; set request.jwt.claim.sub='${who}'; ${q}`;
  const p1 = 'aaaaaaaa-0000-0000-0000-000000000001', p2 = 'aaaaaaaa-0000-0000-0000-000000000002';
  await sql(as(p1, `insert into public.ib_matches(id,host_player,scenario,initial_state) values('hrdnzz','${p1}',0,'{}');`));
  await sql(as(p2, `select from public.ib_join_match('hrdnzz');`));
  // Deployment and turn writes go through the moved ib_my_seat policies and the revoked trigger functions.
  for (const [who, seat] of [[p1, 1], [p2, 2]] as const) {
    await sql(as(who, `insert into public.ib_deployments(match_id,seat,player,commit_hash) values('hrdnzz',${seat},'${who}',repeat('a',64));`));
  }
  for (const [who, seat] of [[p1, 1], [p2, 2]] as const) {
    await sql(as(who, `update public.ib_deployments set formation='[{"id":"u","col":0}]', salt='1234567890123456' where match_id='hrdnzz' and seat=${seat};`));
  }
  await sql(as(p1, `insert into public.ib_turns(match_id,turn_index,seat,player,commands,fingerprint) values('hrdnzz',0,1,'${p1}','[{"type":"endTurn"}]','12345678');`));
  expect(await sql(as(p2, `select count(*) || ',' || (select turn_count from public.ib_matches where id='hrdnzz') from public.ib_turns where match_id='hrdnzz';`))).toBe('1,1');
  expect(await sql(as(p2, `select count(*) from public.ib_deployments where match_id='hrdnzz';`))).toBe('2');
  // Not callable by API roles any more: the seat helper left the exposed schema, triggers can't be invoked.
  expect(await sql(as(p1, `select public.ib_my_seat('hrdnzz');`), true)).toContain('does not exist');
  expect(await sql(as(p1, `select ib_private.ib_my_seat('hrdnzz');`), true)).toContain('permission denied');
  for (const fn of ['ib_turns_before_insert', 'ib_turns_after_insert', 'ib_touch_activity']) {
    expect(await sql(`select has_function_privilege('authenticated', 'public.${fn}()', 'execute') or has_function_privilege('anon', 'public.${fn}()', 'execute');`)).toBe('f');
  }
  expect(await sql(`select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname like 'ib\\_%' and p.prokind = 'f' and not p.prosecdef
      and p.prorettype = 'trigger'::regtype and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c like 'search_path=%');`)).toBe('0');
  expect(await sql(`select count(*) from pg_policies where tablename in ('ib_ranked_profiles','ib_ranked_results');`)).toBe('2');
});

(enabled ? test : test.skip)('rules bumps: the referee can void a match, and the bump migration ends every battle in play', async () => {
  const one = 'dddddddd-0000-0000-0000-000000000001', two = 'dddddddd-0000-0000-0000-000000000002';
  for (const [who, name] of [[one, 'One'], [two, 'Two']]) await sql(`select public.ib_ranked_profile('${who}','pgs-b${name}','B${name}');`);
  for (const id of ['bumpaa', 'bumpbb']) {
    await sql(service(mutate('create', one, id, `{"scenario":${id === 'bumpaa' ? 0 : 1},"initial":{"rules":1}}`)));
    await sql(service(mutate('join', two, id)));
  }
  // The Edge function's direct service-role update passes the ranked guards.
  await sql(service(`update public.ib_matches set status='abandoned' where id='bumpaa' and status in ('open','active');`));
  await sql(`insert into public.ib_matches(id,host_player,scenario,initial_state) values('bumpcc','${one}',0,'{}');`);
  // A client can write any stamp; the migration must not trip over it.
  await sql(`insert into public.ib_matches(id,host_player,scenario,initial_state) values('bumpff','${one}',0,'{"rules":"x"}');`);
  // Already on the new rules (2): kept.
  await sql(`insert into public.ib_matches(id,host_player,scenario,initial_state) values('bumpee','${one}',0,'{"rules":2}');`);
  // What each rules bump ships (see DEPLOYMENT.md). Run as the migration runner: no API role at all.
  await sql(`begin; ${await Bun.file('supabase/migrations/0007_hold_objective_rules.sql').text()} commit;`);
  expect(await sql(`select string_agg(id || ':' || status, ',' order by id) from public.ib_matches where id like 'bump%';`)).toBe('bumpaa:abandoned,bumpbb:abandoned,bumpcc:abandoned,bumpee:open,bumpff:abandoned');
  expect(await sql(`select count(*) from public.ib_ranked_results where match_id like 'bump%';`)).toBe('0');
  // Later bumps retire the previous version in turn and keep their own.
  await sql(`insert into public.ib_matches(id,host_player,scenario,initial_state) values('bumpgg','${one}',0,'{"rules":5}');`);
  await sql(`begin; ${await Bun.file('supabase/migrations/0016_reserve_orders_rules.sql').text()} commit;`);
  expect(await sql(`select string_agg(id || ':' || status, ',' order by id) from public.ib_matches where id in ('bumpee','bumpgg');`)).toBe('bumpee:abandoned,bumpgg:open');
  // Without the setting, the ranked write guard would refuse the migration.
  await sql(service(mutate('create', one, 'bumpdd', '{"scenario":2,"initial":{}}')));
  expect(await sql(`update public.ib_matches set status='abandoned' where status in ('open','active');`, true)).toContain('require the referee');
});

(enabled ? test : test.skip)('matchmaking pairs searchers at random, never with themselves, and invites stay private', async () => {
  const a = 'eeeeeeee-0000-0000-0000-00000000000a', b = 'eeeeeeee-0000-0000-0000-00000000000b', c = 'eeeeeeee-0000-0000-0000-00000000000c';
  for (const [who, name] of [[a, 'A'], [b, 'B'], [c, 'C']]) await sql(`select public.ib_ranked_profile('${who}','pgs-m${name}','M${name}');`);
  const search = (actor: string, id: string, rules = 1) =>
    `select m.id || ':' || m.status || ':' || m.matchmaking from public.ib_ranked_matchmake('${actor}','${id}','{"rules":${rules},"scenario":2,"initial":{"rules":${rules}}}'::jsonb) m;`;
  expect(await sql(client(search(a, 'mmaaaa')), true)).toContain('permission denied');
  // Nobody waiting: A opens a battle; searching again returns it rather than a duplicate.
  expect(await sql(service(search(a, 'mmaaaa')))).toBe('mmaaaa:open:true');
  expect(await sql(service(search(a, 'mmaaab')))).toBe('mmaaaa:open:true');
  // A's own invite for the same map is a separate, private room.
  await sql(service(mutate('create', a, 'mminvt', '{"scenario":2,"initial":{"rules":1}}')));
  expect(await sql(`select matchmaking from public.ib_matches where id='mminvt';`)).toBe('f');
  // C, on other rules, can't be paired with A and waits instead.
  expect(await sql(service(search(c, 'mmcccc', 2)))).toBe('mmcccc:open:true');
  // B is paired into A's battle as Red; the invite is never offered to strangers.
  expect(await sql(service(search(b, 'mmbbbb')))).toBe('mmaaaa:active:true');
  expect(await sql(`select guest_player from public.ib_matches where id='mmaaaa';`)).toBe(b);
  expect(await sql(`select status from public.ib_matches where id='mminvt';`)).toBe('open');
  // B retrying after a lost response gets the same battle, not a new one.
  expect(await sql(service(search(b, 'mmbbbc')))).toBe('mmaaaa:active:true');
  expect(await sql(`select count(*) from public.ib_matches where id in ('mmbbbb','mmbbbc');`)).toBe('0');
  // A's own first response was lost and B joined before A retried: A gets the battle back as host.
  expect(await sql(service(search(a, 'mmaaac')))).toBe('mmaaaa:active:true');
  // Once each has deployed, or the pairing is no longer recent, searching again starts afresh.
  for (const [who, seat] of [[a, 1], [b, 2]] as const) await sql(service(mutate('commit', who, 'mmaaaa', `{"seat":${seat},"commitHash":"${'a'.repeat(64)}"}`)));
  expect(await sql(service(search(a, 'mmaaad')))).toBe('mmaaad:open:true');
  expect(await sql(service(search(b, 'mmbbbd')))).toBe('mmaaad:active:true');
  await sql(service(`update public.ib_matches set last_move_at=now()-interval '3 minutes' where id='mmaaad';`));
  expect(await sql(service(search(a, 'mmaaae')))).toBe('mmaaae:open:true');
  // The battle list marks a waiting matchmaking battle.
  expect(await sql(`select b->>'state' || ',' || (b->>'matchmaking') from jsonb_array_elements(public.ib_ranked_overview('${c}')->'matches') b where b->>'id'='mmcccc';`)).toBe('invite,true');
  // Matchmaking is fixed once set, and the ten-battle cap applies.
  expect(await sql(service(`update public.ib_matches set matchmaking=false where id='mmcccc';`), true)).toContain('immutable');
  for (let i = 0; i < 9; i++) await sql(service(mutate('create', c, `mmcap${'abcdefghj'[i]}`, `{"scenario":${i},"initial":{}}`)));
  expect(await sql(service(search(c, 'mmcccd')), true)).toContain('Finish an existing ranked match');
});

(enabled ? test : test.skip)('AI commanders take battles nobody joined, are rated, and stay off the ladder', async () => {
  const d = 'eeeeeeee-0000-0000-0000-00000000000d', recruit = '00000000-0000-4000-8000-00000000a101', veteranBot = '00000000-0000-4000-8000-00000000a102';
  await sql(`select public.ib_ranked_profile('${d}','pgs-md','MD'); update public.ib_ranked_profiles set rating=1290 where player='${d}';`);
  // Seated waiting battles from earlier tests must not count here.
  await sql(service(`select public.ib_ranked_assign_bots(interval '0'); update public.ib_ranked_bots set enabled=false;`));
  const waiting = (id: string) => sql(`select set_config('ib.ranked_write','on',false); insert into public.ib_matches(id,host_player,scenario,initial_state,ranked,matchmaking) values('${id}','${d}',0,'{}',true,true);`);
  const assign = (wait: string) => sql(service(`select public.ib_ranked_assign_bots(interval '${wait}');`));
  await waiting('aiaaaa');
  expect(await sql(client(`select public.ib_ranked_assign_bots();`), true)).toContain('permission denied');
  // Retired commanders take no seats.
  expect(await assign('0')).toBe('0');
  await sql(`update public.ib_ranked_bots set enabled=true;`);
  // A human still has the first minute to join.
  expect(await assign('1 hour')).toBe('0');
  // Then the commander rated closest to the host takes Red.
  expect(await assign('0')).toBe('1');
  expect(await sql(`select status || ',' || guest_player from public.ib_matches where id='aiaaaa';`)).toBe(`active,${veteranBot}`);
  const opponent = await sql(`select b->'opponent' from jsonb_array_elements(public.ib_ranked_overview('${d}')->'matches') b where b->>'id'='aiaaaa';`);
  expect(JSON.parse(opponent)).toMatchObject({ display_name: 'Old Guard (AI)', bot: true, rank: null });
  // The commander moves through the referee like anyone else, and the result is rated.
  await sql(service(mutate('commit', veteranBot, 'aiaaaa', `{"seat":2,"commitHash":"${'b'.repeat(64)}"}`)));
  await sql(service(mutate('resign', d, 'aiaaaa')));
  expect(await sql(`select status from public.ib_matches where id='aiaaaa';`)).toBe('guest_won');
  // Rated for the player only: the commander's rating is fixed, so nobody can pump or sink it.
  expect(await sql(`select games || ',' || rating from public.ib_ranked_profiles where player='${veteranBot}';`)).toBe('1,1300');
  expect(await sql(`select (rating_delta < 0) || ',' || guest_delta from public.ib_ranked_results where match_id='aiaaaa';`)).toBe('true,0');
  expect(Number(await sql(`select rating from public.ib_ranked_profiles where player='${d}';`))).toBeLessThan(1290);
  // Off the ladder: no commander is listed, and human ranks don't count them.
  const ladder = JSON.parse(await sql(`select public.ib_ranked_leaderboard('${d}');`));
  expect(ladder.players.some((p: { bot: boolean }) => p.bot)).toBe(false);
  const humansAbove = await sql(`select count(*) from public.ib_ranked_profiles p where games > 0 and rating > (select rating from public.ib_ranked_profiles where player='${d}')
    and not exists (select 1 from public.ib_ranked_bots b where b.player = p.player);`);
  expect(ladder.you.rank).toBe(Number(humansAbove) + 1);
  // At most three unfinished battles against commanders per player; further ones wait for humans.
  for (const id of ['aibbbb', 'aicccc', 'aidddd', 'aieeee']) await waiting(id);
  expect(await assign('0')).toBe('3');
  expect(await sql(`select status from public.ib_matches where id='aieeee';`)).toBe('open');
  await sql(service(mutate('resign', d, 'aibbbb')));
  expect(await assign('0')).toBe('1');
  expect([recruit, veteranBot]).toContain(await sql(`select guest_player from public.ib_matches where id='aieeee';`));
});

const daily = (uid: string, q: string) => `set role authenticated; set request.jwt.claim.role='authenticated'; set request.jwt.claim.sub='${uid}'; ${q}`;
const today = `(now() at time zone 'utc')::date`;

test.skipIf(!enabled)('daily horde: first finished run counts, names are generated, the board ranks by waves then losses', async () => {
  const submit = (uid: string, waves: number, lost: number, day = today, commander = 'levy') =>
    sql(daily(uid, `select public.ib_horde_daily_submit(${day}, '${commander}', ${waves}, ${lost});`));
  expect(await submit(host, 6, 3)).toBe('t');
  expect(await submit(host, 10, 0)).toBe('f'); // A second run that day changes nothing.
  expect(await submit(guest, 6, 1)).toBe('t');
  expect(await submit(veteran, 9, 7, `${today} - 1`, 'guard')).toBe('t'); // Yesterday's board.
  expect(await sql(daily(underdog, `select public.ib_horde_daily_submit(${today} - 3, 'levy', 5, 0);`), true)).toContain('not a current day');
  expect(await sql(daily(underdog, `select public.ib_horde_daily_submit(${today}, 'emperor', 5, 0);`), true)).toContain('violates check');
  expect(await sql(daily(underdog, `select public.ib_horde_daily_submit(${today}, 'levy', 11, 0);`), true)).toContain('violates check');
  expect(await sql(`set role anon; set request.jwt.claim.sub=''; select public.ib_horde_daily_submit(${today}, 'levy', 5, 0);`, true)).toMatch(/permission denied|sign-in required/);
  // Fewer losses break the tie; the caller's row is marked, and ids never leave the server.
  const board = await sql(daily(host, `select place || '|' || waves || '|' || lost || '|' || mine || '|' || (name ~ '^[A-Z][a-z]+ [A-Z][a-z]+ [A-Z][a-z]+$') from public.ib_horde_daily_board(${today});`));
  expect(board.split('\n')).toEqual(['1|6|1|false|true', '2|6|3|true|true']);
  expect(await sql(daily(host, `select count(*) from public.ib_horde_daily_board(${today}, 1);`))).toBe('2'); // Top one, plus the caller.
  expect(await sql(daily(host, `select count(*) from public.ib_horde_daily;`))).toBe('0'); // Row-level security hides the table.
  expect(await sql(daily(host, `select ib_private.ib_horde_name('${host}');`), true)).toContain('permission denied');
  expect(await sql(`select ib_private.ib_horde_name('${host}') = ib_private.ib_horde_name('${host}');`)).toBe('t');
  // Signed out, the board still reads, with no row marked; the limit is clamped to 1..100.
  expect(await sql(`set role anon; set request.jwt.claim.sub=''; select string_agg(place || '|' || mine, ',') from public.ib_horde_daily_board(${today}, null);`)).toBe('1|false,2|false');
  expect(await sql(`set role anon; select count(*) from public.ib_horde_daily_board(${today}, -5);`)).toBe('1');
  // The latest migration can run again without losing rows.
  await sql(`begin; ${await Bun.file('supabase/migrations/0014_horde_daily_retries.sql').text()} commit;`);
  expect(await sql(`select count(*) from public.ib_horde_daily;`)).toBe('3');
});

test.skipIf(!enabled)('daily horde: retries are recorded and rank before losses', async () => {
  const day = `${today} + 1`;
  const submit = (uid: string, waves: number, lost: number, retries: number) =>
    sql(daily(uid, `select public.ib_horde_daily_submit(${day}, 'levy', ${waves}, ${lost}, ${retries});`));
  expect(await submit(host, 10, 9, 0)).toBe('t');
  expect(await submit(guest, 10, 1, 3)).toBe('t');
  // An older client's four-argument call still records a run, with no retry count: it ranks after counted runs.
  expect(await sql(daily(veteran, `select public.ib_horde_daily_submit(${day}, 'guard', 10, 0);`))).toBe('t');
  expect(await sql(daily('33333333-3333-3333-3333-333333333333', `select public.ib_horde_daily_submit(${day}, 'levy', 8, 0, 0);`))).toBe('t');
  expect(await sql(daily(underdog, `select public.ib_horde_daily_submit(${day}, 'levy', 5, 0, -1);`), true)).toContain('violates check');
  const board = await sql(daily(guest, `select place || '|' || waves || '|' || lost || '|' || coalesce(retries::text, '-') || '|' || mine from public.ib_horde_daily_board(${day});`));
  expect(board.split('\n')).toEqual(['1|10|9|0|false', '2|10|1|3|true', '3|10|0|-|false', '4|8|0|0|false']);
});

(enabled ? test : test.skip)('casual players name only their own seat, with Google-hosted pictures only', async () => {
  const as = (who: string, q: string) => `set role authenticated; set request.jwt.claim.role='authenticated'; set request.jwt.claim.sub='${who}'; ${q}`;
  const p1 = 'bbbbbbbb-0000-0000-0000-000000000001', p2 = 'bbbbbbbb-0000-0000-0000-000000000002';
  const picture = 'https://lh3.googleusercontent.com/a/abc123=s96-c';
  // The host names themselves on creation; the guest seat can't be pre-named.
  await sql(as(p1, `insert into public.ib_matches(id,host_player,scenario,initial_state,host_name,host_avatar,guest_name)
    values('namezz','${p1}',0,'{}','Ada','${picture}','Fake');`));
  expect(await sql(`select host_name || ',' || host_avatar || ',' || coalesce(guest_name,'-') from public.ib_matches where id='namezz';`)).toBe(`Ada,${picture},-`);
  await sql(as(p2, `select from public.ib_join_match('namezz');`));
  await sql(as(p2, `update public.ib_matches set guest_name='Bo', guest_avatar=null where id='namezz';`));
  expect(await sql(as(p2, `update public.ib_matches set host_name='Loser' where id='namezz';`), true)).toContain('only the host');
  expect(await sql(as(p1, `update public.ib_matches set guest_name='Loser' where id='namezz';`), true)).toContain('only the guest');
  expect(await sql(as(p2, `update public.ib_matches set guest_avatar='https://evil.example/x.png' where id='namezz';`), true)).toContain('identity_check');
  expect(await sql(as(p2, `update public.ib_matches set guest_avatar='https://lh3.googleusercontent.com.evil.example/x' where id='namezz';`), true)).toContain('identity_check');
  expect(await sql(as(p2, `update public.ib_matches set guest_name=' padded ' where id='namezz';`), true)).toContain('identity_check');
  expect(await sql(as(p2, `update public.ib_matches set guest_name=repeat('x',41) where id='namezz';`), true)).toContain('identity_check');
  expect(await sql(as(p2, `update public.ib_matches set guest_name=E'\\u202eBo' where id='namezz';`), true)).toContain('identity_check');
  expect(await sql(as(p2, `update public.ib_matches set guest_avatar='https://1.2.3.4.bc.googleusercontent.com/t.png' where id='namezz';`), true)).toContain('identity_check');
  expect(await sql(as(p1, `select host_name || ',' || guest_name from public.ib_matches where id='namezz';`))).toBe('Ada,Bo');
  // Names are final once the battle is over.
  await sql(as(p2, `update public.ib_matches set status='host_won' where id='namezz';`));
  expect(await sql(as(p2, `update public.ib_matches set guest_name='Later' where id='namezz';`), true)).toContain('final');
  // Ranked cards carry the Play Games picture.
  await sql(`update public.ib_ranked_profiles set avatar_url='${picture}' where player='${guest}';`);
  expect(await sql(service(`select public.ib_ranked_card(p,'${host}')->>'avatar_url' from public.ib_ranked_profiles p where player='${guest}';`))).toBe(picture);
  expect(await sql(`update public.ib_ranked_profiles set avatar_url='http://lh3.googleusercontent.com/a' where player='${guest}';`, true)).toContain('avatar_check');
});

test.skipIf(!enabled)('turn alerts: every wait on a player reaches ib-notify once, from casual and ranked battles alike', async () => {
  const a = 'aaaaaaaa-0000-0000-0000-00000000000a', b = 'bbbbbbbb-0000-0000-0000-00000000000b';
  const rhea = '66666666-0000-0000-0000-000000000006', sol = '77777777-0000-0000-0000-000000000007';
  const names: Record<string, string> = { [a]: 'A', [b]: 'B', [rhea]: 'Rhea', [sol]: 'Sol' };
  const as = (uid: string, q: string) => `set role authenticated; set request.jwt.claim.role='authenticated'; set request.jwt.claim.sub='${uid}'; ${q}`;
  const token = (name: string) => `${name}:${'x'.repeat(40)}`;
  // Each alert sent since the last call, as "player:kind", oldest first.
  const alerts = async () => {
    const rows = await sql(`select body->>'player', body->>'kind' from net.calls order by id; delete from net.calls;`);
    return rows ? rows.split('\n').map(row => { const [player, kind] = row.split('|'); return `${names[player!] ?? player}:${kind}`; }) : [];
  };
  const turn = (uid: string, id: string, index: number) =>
    sql(as(uid, `insert into public.ib_turns(match_id,turn_index,seat,player,commands,fingerprint) values('${id}',${index},${index % 2 + 1},'${uid}','[{"type":"endTurn"}]','12345678');`));
  const commit = (uid: string, id: string, seat: number) =>
    sql(as(uid, `insert into public.ib_deployments(match_id,seat,player,commit_hash) values('${id}',${seat},'${uid}',repeat('a',64));`));
  const reveal = (uid: string, id: string) =>
    sql(as(uid, `update public.ib_deployments set formation='[{"id":"unit","col":0}]', salt='1234567890123456' where match_id='${id}' and player='${uid}';`));

  // Registering: signed-in players only, well-formed tokens, five devices each, invisible to clients.
  expect(await sql(as(a, `select public.ib_push_register('not a token');`), true)).toContain('violates check');
  expect(await sql(`set role anon; set request.jwt.claim.sub=''; select public.ib_push_register('${token('anon')}');`, true)).toMatch(/permission denied|sign-in required/);
  for (const device of ['a0', 'a1', 'a2', 'a3', 'a4', 'a5']) await sql(as(a, `select public.ib_push_register('${token(device)}');`));
  await sql(as(b, `select public.ib_push_register('${token('b')}'); select public.ib_push_register('${token('b')}');`));
  expect(await sql(`select string_agg(token, ',' order by token) from public.ib_push_devices where player='${a}';`))
    .toBe(['a1', 'a2', 'a3', 'a4', 'a5'].map(token).join(','));
  expect(await sql(`select count(*) from public.ib_push_devices where player='${b}';`)).toBe('1');
  expect(await sql(as(a, `select count(*) from public.ib_push_devices;`))).toBe('0');
  expect(await sql(as(a, `select ib_private.ib_turn_alert(null::public.ib_matches, 1::smallint, 'turn');`), true)).toContain('permission denied');
  expect(await sql(as(a, `select public.ib_prune_push_devices();`), true)).toContain('permission denied');

  // Without the Vault entries nothing is sent, and play goes on.
  await sql(as(a, `insert into public.ib_matches(id,host_player,scenario,initial_state) values('alertz','${a}',1,'{}');`));
  await sql(as(b, `select from public.ib_join_match('alertz');`));
  expect(await alerts()).toEqual([]);
  await sql(`insert into vault.decrypted_secrets values ('ib_notify_url','https://example.test/functions/v1/ib-notify'), ('ib_notify_secret','test-secret');`);

  // A casual battle: joining, sealing in either order, revealing, then alternating turns.
  await sql(as(a, `insert into public.ib_matches(id,host_player,scenario,initial_state) values('alerta','${a}',1,'{}');`));
  expect(await alerts()).toEqual([]);
  await sql(as(b, `select from public.ib_join_match('alerta');`));
  expect(JSON.parse(await sql(`select json_build_object('url', url, 'body', body, 'auth', headers->>'Authorization') from net.calls;`))).toEqual({
    url: 'https://example.test/functions/v1/ib-notify', auth: 'Bearer test-secret',
    body: { player: a, match: 'alerta', kind: 'joined', ranked: false, scenario: 1, opponent: null },
  });
  expect(await alerts()).toEqual(['A:joined']);
  await commit(b, 'alerta', 2);
  expect(await alerts()).toEqual(['A:deploy']);
  await commit(a, 'alerta', 1);
  expect(await alerts()).toEqual(['B:reveal']);
  await reveal(a, 'alerta'); // B sealed first and was told above
  expect(await alerts()).toEqual([]);
  await reveal(b, 'alerta');
  expect(await alerts()).toEqual(['A:start']);
  await turn(a, 'alerta', 0);
  expect(await alerts()).toEqual(['B:turn']);
  await turn(b, 'alerta', 1);
  expect(await alerts()).toEqual(['A:turn']);
  // Alerts leave at commit, never from a transaction that may still roll back.
  expect(await sql(`begin; insert into public.ib_turns(match_id,turn_index,seat,player,commands,fingerprint) values('alerta',2,1,'${a}','[{"type":"endTurn"}]','12345678');
    select count(*) from net.calls; commit;`)).toBe('0');
  expect(await alerts()).toEqual(['B:turn']);
  await sql(`begin; insert into public.ib_turns(match_id,turn_index,seat,player,commands,fingerprint) values('alerta',3,2,'${b}','[{"type":"endTurn"}]','12345678'); rollback;`);
  expect(await alerts()).toEqual([]);

  // The opponent who sealed second and never revealed hears about it when the other side reveals.
  await sql(as(a, `insert into public.ib_matches(id,host_player,scenario,initial_state) values('alertb','${a}',0,'{}');`));
  await sql(as(b, `select from public.ib_join_match('alertb');`));
  await commit(a, 'alertb', 1);
  await commit(b, 'alertb', 2);
  expect(await alerts()).toEqual(['A:joined', 'B:deploy', 'A:reveal']);
  await reveal(a, 'alertb');
  expect(await alerts()).toEqual(['B:reveal']);
  await reveal(b, 'alertb');
  expect(await alerts()).toEqual(['A:start']);

  // A host may seal while the invite is open (0011): the guest joining then asks nothing of them, and the
  // guest's seal asks for the reveal. Alerts name casual opponents who chose a name (0012).
  await sql(as(a, `insert into public.ib_matches(id,host_player,scenario,initial_state,host_name) values('alertc','${a}',2,'{}','Ada');`));
  await commit(a, 'alertc', 1);
  await sql(as(b, `select from public.ib_join_match('alertc'); update public.ib_matches set guest_name='Bo' where id='alertc';`));
  expect(await alerts()).toEqual([]);
  await commit(b, 'alertc', 2);
  expect(await sql(`select body->>'opponent' from net.calls;`)).toBe('Bo');
  expect(await alerts()).toEqual(['A:reveal']);
  await reveal(a, 'alertc');
  expect(await sql(`select body->>'opponent' from net.calls;`)).toBe('Ada');
  expect(await alerts()).toEqual(['B:reveal']);

  // A failing pg_net or a missing secret never blocks a move.
  await sql(`alter function net.http_post(text,jsonb,jsonb,jsonb,integer) rename to http_post_off;`);
  await turn(a, 'alertb', 0);
  await sql(`alter function net.http_post_off(text,jsonb,jsonb,jsonb,integer) rename to http_post;`);
  await sql(`delete from vault.decrypted_secrets where name='ib_notify_secret';`);
  await turn(b, 'alertb', 1);
  expect(await sql(`select turn_count from public.ib_matches where id='alertb';`)).toBe('2');
  expect(await alerts()).toEqual([]);
  await sql(`insert into vault.decrypted_secrets values ('ib_notify_secret','test-secret');`);
  // Nor does an error in the triggers themselves, which would otherwise undo the move at commit.
  await sql(`alter function ib_private.ib_turn_alert(public.ib_matches, smallint, text) rename to ib_turn_alert_off;`);
  await turn(a, 'alertb', 2);
  await sql(`alter function ib_private.ib_turn_alert_off(public.ib_matches, smallint, text) rename to ib_turn_alert;`);
  expect(await sql(`select turn_count from public.ib_matches where id='alertb';`)).toBe('3');
  expect(await alerts()).toEqual([]);
  await turn(b, 'alertb', 3);
  expect(await alerts()).toEqual(['A:turn']);
  // Turning alerts off stops them; a resignation tells nobody.
  await sql(as(b, `select public.ib_push_unregister('${token('b')}');`));
  await turn(a, 'alertb', 4);
  expect(await alerts()).toEqual([]);
  await sql(as(b, `update public.ib_matches set status='host_won' where id='alertb';`));
  expect(await alerts()).toEqual([]);

  // Ranked: matchmaking pairs Sol into Rhea's battle, and alerts name the opponent. Rules 99 keeps
  // earlier tests' waiting battles out of this pairing.
  await sql(`select public.ib_ranked_profile('${rhea}','pgs-rhea','Rhea'); select public.ib_ranked_profile('${sol}','pgs-sol','Sol');`);
  for (const [uid, name] of [[rhea, 'rhea'], [sol, 'sol']]) await sql(as(uid!, `select public.ib_push_register('${token(name!)}');`));
  const search = (uid: string, id: string) => sql(service(`select (public.ib_ranked_matchmake('${uid}','${id}','{"rules":99,"scenario":2,"initial":{"rules":99}}'::jsonb)).id;`));
  expect(await search(rhea, 'rkaaaa')).toBe('rkaaaa');
  expect(await search(sol, 'rkbbbb')).toBe('rkaaaa');
  expect(await sql(`select body->>'opponent' || ',' || (body->>'ranked') || ',' || (body->>'scenario') from net.calls;`)).toBe('Sol,true,2');
  expect(await alerts()).toEqual(['Rhea:joined']);
  await sql(service(mutate('commit', rhea, 'rkaaaa', `{"seat":1,"commitHash":"${'a'.repeat(64)}"}`)));
  await sql(service(mutate('commit', sol, 'rkaaaa', `{"seat":2,"commitHash":"${'a'.repeat(64)}"}`)));
  await sql(service(mutate('reveal', rhea, 'rkaaaa', '{"formation":[{"id":"unit","col":0}],"salt":"1234567890123456"}')));
  await sql(service(mutate('reveal', sol, 'rkaaaa', '{"formation":[{"id":"unit","col":0}],"salt":"1234567890123456"}')));
  expect(await alerts()).toEqual(['Sol:deploy', 'Rhea:reveal', 'Sol:reveal', 'Rhea:start']);
  await sql(service(mutate('turn', rhea, 'rkaaaa', '{"index":0,"commands":[{"type":"endTurn"}],"fingerprint":"12345678","winner":null}')));
  expect(await sql(`select body->>'opponent' from net.calls;`)).toBe('Rhea');
  expect(await alerts()).toEqual(['Sol:turn']);
  // A turn that wins the battle finishes it in the same transaction: nobody is told to move.
  await sql(service(mutate('turn', sol, 'rkaaaa', '{"index":1,"commands":[{"type":"endTurn"}],"fingerprint":"12345678","winner":2}')));
  expect(await sql(`select status from public.ib_matches where id='rkaaaa';`)).toBe('guest_won');
  expect(await alerts()).toEqual([]);
  // An AI commander taking a waiting battle counts as an opponent found.
  expect(await search(rhea, 'rkcccc')).toBe('rkcccc');
  await sql(service(`select public.ib_ranked_assign_bots(interval '0');`));
  expect(await sql(`select body->>'opponent' like '%(AI)' from net.calls where body->>'match'='rkcccc';`)).toBe('t');
  expect((await alerts()).filter(alert => alert.startsWith('Rhea'))).toEqual(['Rhea:joined']);
  // Deleting a ranked profile forgets its devices; idle devices are pruned after 60 days.
  await sql(service(`select public.ib_ranked_delete_profile('${rhea}');`));
  expect(await sql(`select count(*) from public.ib_push_devices where player='${rhea}';`)).toBe('0');
  await sql(`update public.ib_push_devices set updated_at = now() - interval '61 days' where player='${sol}';`);
  expect(await sql(service('select public.ib_prune_push_devices();'))).toBe('1');
  expect(await sql(`select count(*) from public.ib_push_devices where player in ('${a}','${sol}');`)).toBe('5');
  // The migration can run again without losing devices.
  await sql(`begin; ${await Bun.file('supabase/migrations/0013_turn_alerts.sql').text()} commit;`);
  expect(await sql(`select count(*) from public.ib_push_devices where player='${a}';`)).toBe('5');
});
