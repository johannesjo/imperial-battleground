// Phone screenshot checks: `bun run test:screens`, or `bun run test:screens --update-snapshots` to refresh the baselines.
import { defineConfig } from '@playwright/test';
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

// Pin the system fonts the browser can see, so a machine with more or other fonts renders the same pixels.
// Cinzel still loads from public/fonts like in the app. CI installs these with fonts-dejavu-core and fonts-noto-color-emoji.
const FONT_FILES = [
  '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',
  '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf',
  '/usr/share/fonts/truetype/dejavu/DejaVuSerif.ttf',
  '/usr/share/fonts/truetype/dejavu/DejaVuSerif-Bold.ttf',
  '/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf',
  '/usr/share/fonts/truetype/dejavu/DejaVuSansMono-Bold.ttf',
  '/usr/share/fonts/truetype/noto/NotoColorEmoji.ttf',
];
const fontDir = resolve('node_modules/.cache/screens-fonts');
const missing = FONT_FILES.filter(file => !existsSync(file));
if (missing.length) throw new Error(`Screenshot checks need these fonts (apt install fonts-dejavu-core fonts-noto-color-emoji): ${missing.join(', ')}`);
// Every worker loads this file again, maybe while browsers already run, so only add what is missing; never delete.
mkdirSync(`${fontDir}/files`, { recursive: true });
for (const file of FONT_FILES) {
  const link = `${fontDir}/files/${file.split('/').at(-1)}`;
  if (!existsSync(link)) symlinkSync(file, link);
}
const alias = (generic: string, family: string) => `<alias binding="same"><family>${generic}</family><prefer><family>${family}</family></prefer></alias>`;
const fontsConf = `<?xml version="1.0"?><!DOCTYPE fontconfig SYSTEM "fonts.dtd"><fontconfig>
<dir>${fontDir}/files</dir><cachedir>${fontDir}/cache</cachedir>
${alias('system-ui', 'DejaVu Sans')}${alias('sans-serif', 'DejaVu Sans')}${alias('serif', 'DejaVu Serif')}
${alias('monospace', 'DejaVu Sans Mono')}${alias('emoji', 'Noto Color Emoji')}
</fontconfig>`;
if (!existsSync(`${fontDir}/fonts.conf`) || readFileSync(`${fontDir}/fonts.conf`, 'utf8') !== fontsConf) writeFileSync(`${fontDir}/fonts.conf`, fontsConf);

// Not Vite's preview port: a running production preview has no test hook and must not be reused.
const PORT = 4317;
const phone = { isMobile: true, hasTouch: true, deviceScaleFactor: 1,
  userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Mobile Safari/537.36' };

export default defineConfig({
  testDir: 'tests/screens',
  testMatch: '*.screens.ts',
  snapshotPathTemplate: '{testDir}/__snapshots__/{projectName}/{arg}{ext}',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  expect: {
    // Absorbs sub-pixel antialiasing noise between machines; a moved or clipped element changes far more.
    toHaveScreenshot: { maxDiffPixelRatio: 0.002, threshold: 0.2, animations: 'disabled', caret: 'hide', scale: 'css' },
  },
  use: {
    baseURL: `http://127.0.0.1:${PORT}/imperial-battleground/`,
    // Use the pre-installed browser when one is configured (PLAYWRIGHT_BROWSERS_PATH); never downloads on its own.
    // Unhinted text like Android (Chromium's own default differs by machine: CI runners hint fully), and software
    // rendering without CPU-specific (AVX2 / AVX-512) paths, so every machine draws the same pixels.
    launchOptions: { args: ['--font-render-hinting=none', '--disable-gpu', '--disable-skia-runtime-opts', '--disable-lcd-text'], env: { ...process.env, FONTCONFIG_FILE: `${fontDir}/fonts.conf` } },
    locale: 'en-US',
    timezoneId: 'UTC',
    colorScheme: 'dark',
    contextOptions: { reducedMotion: 'reduce' },
    serviceWorkers: 'block',
    trace: 'retain-on-failure',
  },
  projects: [
    { name: 'portrait-360x640', use: { ...phone, viewport: { width: 360, height: 640 } } },
    { name: 'portrait-390x844', use: { ...phone, viewport: { width: 390, height: 844 } } },
    { name: 'landscape-780x360', use: { ...phone, viewport: { width: 780, height: 360 } } },
  ],
  webServer: {
    command: `bunx vite --port=${PORT} --strictPort --host=127.0.0.1`,
    url: `http://127.0.0.1:${PORT}/imperial-battleground/`,
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
  },
});
