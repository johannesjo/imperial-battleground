// Checks that the hosted game the Android app loads (capacitor.config.ts server.url) actually serves:
// the page answers 200, looks like the game, and its entry script and the fallback page load too.
// Run after every Pages deploy and on a schedule (.github/workflows/site-health.yml), so a site that
// goes 404 (for example when Pages is unpublished) fails loudly instead of only breaking the app.
//
//   bun scripts/check-site.ts [url]
import config from '../capacitor.config';

const siteUrl = process.argv[2] ?? config.server?.url;
if (!siteUrl) throw new Error('No site URL: pass one or set server.url in capacitor.config.ts');

const ATTEMPTS = 6;
const DELAY_MS = 15_000;

async function get(url: string): Promise<{ status: number; body: string }> {
  const response = await fetch(url, {
    redirect: 'follow',
    headers: { 'cache-control': 'no-cache' },
    signal: AbortSignal.timeout(20_000),
  });
  return { status: response.status, body: await response.text() };
}

async function check(): Promise<string[]> {
  const problems: string[] = [];
  const page = await get(siteUrl!);
  if (page.status !== 200) return [`${siteUrl} answered ${page.status}`];
  if (!page.body.includes('<title>Imperial Battleground</title>')) problems.push(`${siteUrl} is not the game page`);
  const entry = page.body.match(/<script[^>]+type="module"[^>]+src="([^"]+)"/)?.[1];
  if (!entry) problems.push(`${siteUrl} has no module entry script`);
  else {
    const entryUrl = new URL(entry, siteUrl).href;
    const script = await get(entryUrl);
    if (script.status !== 200) problems.push(`${entryUrl} answered ${script.status}`);
  }
  const errorPath = config.server?.errorPath;
  if (errorPath) {
    const fallbackUrl = new URL(errorPath, siteUrl).href;
    const fallback = await get(fallbackUrl);
    if (fallback.status !== 200) problems.push(`${fallbackUrl} answered ${fallback.status}`);
  }
  return problems;
}

for (let attempt = 1; ; attempt++) {
  let problems: string[];
  try {
    problems = await check();
  } catch (error) {
    problems = [`${siteUrl}: ${error instanceof Error ? error.message : String(error)}`];
  }
  if (problems.length === 0) {
    console.log(`OK: ${siteUrl} serves the game`);
    break;
  }
  console.error(`Attempt ${attempt}/${ATTEMPTS}:\n  ${problems.join('\n  ')}`);
  if (attempt === ATTEMPTS) {
    console.error('The hosted game is down, so the Android app shows its offline page. If Pages answers 404, check'
      + ' Settings → Pages (source: GitHub Actions) and that the repository is public or on a plan with private Pages.');
    process.exit(1);
  }
  await Bun.sleep(DELAY_MS);
}
