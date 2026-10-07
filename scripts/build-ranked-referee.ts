// Run before deploying the Edge Function. No runtime import escapes its deployment directory.
const result = await Bun.build({
  entrypoints: ['src/ranked-referee.ts'],
  target: 'browser', format: 'esm', minify: false,
});
if (!result.success) throw new AggregateError(result.logs, 'Ranked referee bundle failed');
const destination = 'supabase/functions/ib-ranked/referee.js';
if (Bun.argv.includes('--check')) {
  const existing = Bun.file(destination);
  if (!await existing.exists() || await existing.text() !== await result.outputs[0]!.text()) {
    throw new Error('Ranked referee bundle is stale; run bun scripts/build-ranked-referee.ts');
  }
} else {
  await Bun.write(destination, result.outputs[0]!);
}
