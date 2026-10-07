// Apply supabase/migrations/*.sql that the target database hasn't run yet, in order, each in a
// single transaction together with its history row. Usage:
//   SUPABASE_DB_URL=postgresql://… bun scripts/apply-migrations.ts [--dry-run]
//
// Why not `supabase db push`: the project is shared with 7 Seconds, whose migration history the CLI
// would see as unknown remote versions, and 0001/0002 were applied by hand before any history
// existed. This runner keeps its own history in a schema the Data API doesn't expose, and treats a
// changed file that was already applied as an error: applied migrations are immutable.
import { createHash } from 'node:crypto';
import { readdir } from 'node:fs/promises';

const url = process.env.SUPABASE_DB_URL;
if (!url) throw new Error('Set SUPABASE_DB_URL to the database connection string');
const dryRun = Bun.argv.includes('--dry-run');
const dir = 'supabase/migrations';

async function psql(sql: string, singleTransaction = false): Promise<string> {
  const args = ['psql', url!, '-v', 'ON_ERROR_STOP=1', '-X', '-q', '-At', ...(singleTransaction ? ['-1'] : [])];
  const proc = Bun.spawn(args, { stdin: new Blob([sql]), stdout: 'pipe', stderr: 'pipe' });
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  if (code) throw new Error(err.trim() || `psql exited with ${code}`);
  return out.trim();
}
const literal = (text: string) => `'${text.replaceAll("'", "''")}'`;

// Migrations applied outside this runner before its history existed, recognised by an object each
// one creates.
// The baseline only runs when the history table is first created.
const BASELINE: Record<string, string> = {
  '0001': `to_regclass('public.ib_matches') is not null`,
  '0002': `to_regclass('public.ib_ranked_profiles') is not null`,
  '0003': `to_regprocedure('public.ib_ranked_overview(uuid)') is not null`,
};

const history = await psql(`select to_regclass('ib_private.schema_migrations') is not null;`);
if (history !== 't') {
  const known = await psql(`select ${Object.entries(BASELINE).map(([v, check]) => `case when ${check} then ${literal(v)} end`).join(', ')};`);
  const baseline = known.split('|').filter(Boolean);
  console.log(`No migration history yet; baseline: ${baseline.length ? baseline.join(', ') : 'none (fresh database)'}`);
  if (!dryRun) {
    await psql(`create schema if not exists ib_private;
      revoke all on schema ib_private from public;
      do $$ begin
        if exists (select from pg_roles where rolname = 'anon') then execute 'revoke all on schema ib_private from anon, authenticated'; end if;
      end $$;
      create table ib_private.schema_migrations (version text primary key, checksum text, applied_at timestamptz not null default now());
      ${baseline.map(v => `insert into ib_private.schema_migrations(version) values (${literal(v)});`).join('\n')}`, true);
  }
}

const applied = new Map<string, string | null>();
if (history === 't' || !dryRun) {
  for (const row of (await psql(`select version, coalesce(checksum, '') from ib_private.schema_migrations;`)).split('\n').filter(Boolean)) {
    const [version, checksum] = row.split('|');
    applied.set(version!, checksum || null);
  }
} else {
  for (const [version] of Object.entries(BASELINE)) applied.set(version, null); // approximate for the dry run
}

const files = (await readdir(dir)).filter(f => /^\d+_[\w-]+\.sql$/.test(f)).sort();
let pending = 0;
for (const file of files) {
  const version = file.split('_')[0]!;
  const sql = await Bun.file(`${dir}/${file}`).text();
  const checksum = createHash('sha256').update(sql).digest('hex');
  if (applied.has(version)) {
    const recorded = applied.get(version);
    if (recorded && recorded !== checksum) throw new Error(`${file} changed after it was applied; add a new migration instead`);
    console.log(`= ${file} (already applied)`);
    continue;
  }
  pending++;
  if (dryRun) { console.log(`+ ${file} (pending)`); continue; }
  console.log(`+ ${file}`);
  // The history row goes in first: a concurrent run blocks on the lock, then fails on the primary key.
  await psql(`select pg_advisory_xact_lock(hashtext('ib_private.schema_migrations'));
    insert into ib_private.schema_migrations(version, checksum) values (${literal(version)}, ${literal(checksum)});
    ${sql}`, true);
}
console.log(pending ? `${dryRun ? 'Pending' : 'Applied'}: ${pending} migration(s)` : 'Database is up to date');
