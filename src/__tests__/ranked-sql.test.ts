// Run explicitly with IB_RANKED_SQL_TEST=1 bun test src/__tests__/ranked-sql.test.ts.
// Uses a disposable local PostgreSQL container, with no ports, network or host mounts.
import { afterAll, beforeAll, expect, test } from 'bun:test';

const enabled = process.env.IB_RANKED_SQL_TEST === '1';
const name = `ib-ranked-test-${process.pid}`;
const host = '11111111-1111-1111-1111-111111111111';
const guest = '22222222-2222-2222-2222-222222222222';
const sql = async (query: string, fail = false) => {
  const proc = Bun.spawn(['docker', 'exec', '-i', name, 'psql', '-U', 'postgres', '-v', 'ON_ERROR_STOP=1', '-At'], { stdin: new Blob([query]), stdout: 'pipe', stderr: 'pipe' });
  const [output, error, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  if (fail) { expect(code).not.toBe(0); return error; }
  if (code) throw new Error(error);
  return output.trim();
};
const service = (q: string) => `set request.jwt.claim.role='service_role'; ${q}`;
const client = (q: string) => `set role authenticated; set request.jwt.claim.role='authenticated'; set request.jwt.claim.sub='${host}'; ${q}`;
const mutate = (op: string, actor: string, id: string, payload = '{}') => `select (public.ib_ranked_mutate('${op}','${actor}','${id}','${payload}'::jsonb)).status;`;

beforeAll(async () => {
  if (!enabled) return;
  const p = Bun.spawn(['docker', 'run', '--rm', '--detach', '--network', 'none', '--name', name, '-e', 'POSTGRES_PASSWORD=local-test-only', 'postgres:16-alpine'], { stdout: 'pipe', stderr: 'pipe' });
  if (await p.exited) throw new Error(await new Response(p.stderr).text());
  for (let i = 0; i < 50; i++) {
    const ready = Bun.spawn(['docker', 'exec', name, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres'], { stdout: 'ignore', stderr: 'ignore' });
    if (!await ready.exited) break;
    await Bun.sleep(100);
  }
  await sql(`create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth;
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    create function auth.role() returns text language sql stable as $$ select current_setting('request.jwt.claim.role',true) $$;
    grant usage on schema auth,public to authenticated,anon,service_role;
    create publication supabase_realtime;`);
  await sql(await Bun.file('supabase/migrations/0001_online_matches.sql').text());
  await sql(await Bun.file('supabase/migrations/0002_ranked_matches.sql').text());
  await sql(`grant select,insert,update,delete on all tables in schema public to authenticated,service_role;
    revoke all on public.ib_ranked_profiles,public.ib_ranked_results from authenticated;
    select public.ib_ranked_profile('${host}','pgs-host','Host');
    select public.ib_ranked_profile('${guest}','pgs-guest','Guest');`);
}, 15000);
afterAll(async () => {
  if (enabled) await Bun.spawn(['docker', 'rm', '-f', name], { stdout: 'ignore', stderr: 'ignore' }).exited;
});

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
  expect(await sql('select rating || \',\' || games || \',\' || wins from public.ib_ranked_profiles order by player;')).toBe('1216,1,1\n1184,1,0');
  expect(await sql('select count(*) from public.ib_ranked_results;')).toBe('1');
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
