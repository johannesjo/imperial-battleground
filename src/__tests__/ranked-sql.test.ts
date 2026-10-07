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
    alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;`);
  for (const migration of ['0001_online_matches', '0002_ranked_matches']) await sql(await Bun.file(`supabase/migrations/${migration}.sql`).text());
  await sql(`insert into public.ib_ranked_profiles(player,pgs_player_id,display_name,rating,games,wins,losses) values('${veteran}','pgs-veteran','Veteran',1176,3,1,2),
      ('${underdog}','pgs-underdog','Underdog',1184,1,0,1);
    insert into public.ib_ranked_results(match_id,host_player,guest_player,winner,rating_delta,reason,finished_at) values
      ('vetaaa','${veteran}',null,1,16,'battle',now()-interval '3 days'),
      ('vetbbb',null,'${veteran}',1,20,'battle',now()-interval '2 days'),
      ('vetccc','${veteran}',null,2,-20,'timeout',now()-interval '1 day'),
      ('vetddd',null,'${underdog}',1,16,'battle',now()-interval '1 day');`);
  for (const migration of ['0003_ranked_ladder', '0004_harden_functions', '0005_drop_stale_seat_helper', '0006_rules_version']) await sql(`begin; ${await Bun.file(`supabase/migrations/${migration}.sql`).text()} commit;`);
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
  expect(await sql(client(`set request.jwt.claim.sub='${guest}'; select public.ib_join_match('ranked',1);`), true)).toContain('referee');
  expect(await sql(client(`update public.ib_matches set status='abandoned' where id='ranked';`), true)).toContain('referee');
  expect(await sql(client(mutate('join', guest, 'ranked')), true)).toContain('permission denied');
  expect(await sql(service(mutate('join', guest, 'ranked')))).toContain('active');
  expect(await sql(client(`insert into public.ib_deployments(match_id,seat,player,commit_hash) values('ranked',1,'${host}',repeat('a',64));`), true)).toContain('referee');
  expect(await sql(client(`select * from public.ib_ranked_profiles;`), true)).toContain('permission denied');
  const casualGuest = `set role authenticated; set request.jwt.claim.role='authenticated'; set request.jwt.claim.sub='${guest}'; select status from public.ib_join_match('casual',1);`;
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
  await sql(as(p2, `select from public.ib_join_match('hrdnzz',1);`));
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

(enabled ? test : test.skip)('matches keep their rules version; outdated ones are voided without rating and refused to new joiners', async () => {
  const as = (who: string, q: string) => `set role authenticated; set request.jwt.claim.role='authenticated'; set request.jwt.claim.sub='${who}'; ${q}`;
  const p1 = 'bbbbbbbb-0000-0000-0000-000000000001', p2 = 'bbbbbbbb-0000-0000-0000-000000000002';
  // Casual: the client records its version; a joiner on other rules is refused before taking the seat.
  await sql(as(p1, `insert into public.ib_matches(id,host_player,scenario,initial_state,rules_version) values('rulesa','${p1}',0,'{}',2);`));
  expect(await sql(as(p2, `select from public.ib_join_match('rulesa',1);`), true)).toContain('ib_rules_version 2');
  expect(await sql(`select status || ',' || coalesce(guest_player::text,'-') from public.ib_matches where id='rulesa';`)).toBe('open,-');
  expect(await sql(as(p2, `select status from public.ib_join_match('rulesa',2);`))).toBe('active');
  expect(await sql(as(p1, `select status from public.ib_join_match('rulesa',1);`))).toBe('active'); // participants always get it back
  expect(await sql(as(p1, `update public.ib_matches set rules_version=1 where id='rulesa';`), true)).toContain('immutable');
  // Ranked: the referee stamps its own version on new matches.
  const one = 'cccccccc-0000-0000-0000-000000000001', two = 'cccccccc-0000-0000-0000-000000000002', three = 'cccccccc-0000-0000-0000-000000000003';
  for (const [who, name] of [[one, 'One'], [two, 'Two'], [three, 'Three']]) await sql(`select public.ib_ranked_profile('${who}','pgs-v${name}','V${name}');`);
  await sql(service(mutate('create', one, 'rulesb', '{"scenario":0,"initial":{},"rules":1}')));
  await sql(service(mutate('join', two, 'rulesb', '{"rules":1}')));
  await sql(service(mutate('create', one, 'rulesc', '{"scenario":1,"initial":{},"rules":1}')));
  for (const id of ['rulesd', 'rulese']) {
    await sql(service(mutate('create', three, id, `{"scenario":${id === 'rulesd' ? 0 : 1},"initial":{},"rules":1}`)));
    await sql(service(mutate('join', two, id, '{"rules":1}')));
    for (const [actor, seat] of [[three, 1], [two, 2]] as const) await sql(service(mutate('commit', actor, id, JSON.stringify({ seat, commitHash: 'a'.repeat(64), rules: 1 }))));
    for (const actor of [three, two]) await sql(service(mutate('reveal', actor, id, '{"formation":[{"id":"unit","col":0}],"salt":"1234567890123456","rules":1}')));
  }
  expect(await sql(`select string_agg(id || ':' || rules_version, ',' order by id) from public.ib_matches where id like 'rules_' and ranked;`)).toBe('rulesb:1,rulesc:1,rulesd:1,rulese:1');
  // A version-2 referee stamps its version, and the sweep learns it...
  await sql(service(mutate('create', one, 'rulesf', '{"scenario":2,"initial":{},"rules":2}')));
  expect(await sql(`select rules_version || ',' || (select version from ib_private.ranked_rules) from public.ib_matches where id='rulesf';`)).toBe('2,2');
  // ...creating on new rules voided One's older rooms, with no rating change.
  expect(await sql(`select string_agg(id || ':' || status, ',' order by id) from public.ib_matches where id in ('rulesb','rulesc');`)).toBe('rulesb:abandoned,rulesc:abandoned');
  // A version-1 referee still running mid-deploy is refused the newer match, retryably.
  expect(await sql(service(mutate('join', two, 'rulesf', '{"rules":1}')), true)).toContain('being updated');
  // Any participant's request voids an older match, even a turn or a resignation.
  expect(await sql(service(mutate('turn', two, 'rulesd', '{"index":0,"commands":[{"type":"endTurn"}],"fingerprint":"12345678","rules":2}')))).toBe('abandoned');
  expect(await sql(service(mutate('resign', three, 'rulese', '{"rules":2}')))).toBe('abandoned');
  expect(await sql(`select count(*) from public.ib_turns where match_id='rulesd';`)).toBe('0');
  expect(await sql(`select count(*) from public.ib_ranked_results where match_id like 'rules_';`)).toBe('0');
  expect(await sql(`select string_agg(games::text, ',' order by player) from public.ib_ranked_profiles where player in ('${one}','${two}','${three}');`)).toBe('0,0,0');
  // The idle sweep voids an outdated battle rather than awarding a timeout.
  await sql(service(mutate('create', three, 'rulesg', '{"scenario":0,"initial":{},"rules":1}')));
  // Pretend the version-1 referee was still current while the battle got going.
  await sql(`update ib_private.ranked_rules set version=1;`);
  await sql(service(mutate('join', two, 'rulesg', '{"rules":1}')));
  for (const [actor, seat] of [[three, 1], [two, 2]] as const) await sql(service(mutate('commit', actor, 'rulesg', JSON.stringify({ seat, commitHash: 'a'.repeat(64), rules: 1 }))));
  for (const actor of [three, two]) await sql(service(mutate('reveal', actor, 'rulesg', '{"formation":[{"id":"unit","col":0}],"salt":"1234567890123456","rules":1}')));
  await sql(service(`update ib_private.ranked_rules set version=2; update public.ib_matches set last_move_at=now()-interval '15 days' where id='rulesg';`));
  await sql(service('select public.ib_expire_abandoned_matches();'));
  expect(await sql(`select status from public.ib_matches where id='rulesg';`)).toBe('abandoned');
  expect(await sql(`select count(*) from public.ib_ranked_results where match_id='rulesg';`)).toBe('0');
});
