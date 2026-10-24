// Run before deploying the Edge Function. No runtime import escapes its deployment directory.
// Other Bun versions name locals differently, so build with the version CI pins in .bun-version.
const pinned = (await Bun.file('.bun-version').text()).trim();
if (Bun.version !== pinned) {
  const proc = Bun.spawn(['bunx', `bun@${pinned}`, ...Bun.argv.slice(1)], { stdio: ['inherit', 'inherit', 'inherit'] });
  process.exit(await proc.exited);
}
const result = await Bun.build({
  entrypoints: ['src/ranked-referee.ts'],
  target: 'browser', format: 'esm', minify: false,
});
if (!result.success) throw new AggregateError(result.logs, 'Ranked referee bundle failed');
// Bun versions order the trailing export list differently; sort it so any Bun builds the same file.
const bundle = (await result.outputs[0]!.text()).replace(
  /\nexport \{\n([^}]*)\n\};\n$/,
  (_, names: string) => {
    const sorted = names.split(',\n').map((name) => name.trim()).sort();
    return `\nexport {\n${sorted.map((name) => `  ${name}`).join(',\n')}\n};\n`;
  },
);
const destination = 'supabase/functions/ib-ranked/referee.js';
if (Bun.argv.includes('--check')) {
  const existing = Bun.file(destination);
  if (!await existing.exists() || await existing.text() !== bundle) {
    throw new Error('Ranked referee bundle is stale; run bun scripts/build-ranked-referee.ts');
  }
} else {
  await Bun.write(destination, bundle);
}
