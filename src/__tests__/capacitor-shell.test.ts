import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// The Android app is a shell around the hosted game (server.url). When that site can't load, Capacitor
// shows server.errorPath from the APK; these checks keep that fallback wired up and working.
// Read as text: the configs live outside tsconfig's rootDir.
const root = join(import.meta.dir, '..', '..');
const read = (file: string) => readFileSync(join(root, file), 'utf8');
const field = (source: string, name: string) => source.match(new RegExp(`${name}:\\s*'([^']*)'`))?.[1] ?? '';
const capacitorConfig = read('capacitor.config.ts');

describe('Android shell', () => {
  const serverUrl = field(capacitorConfig, 'url');
  const errorPath = field(capacitorConfig, 'errorPath');

  test('loads the hosted game over HTTPS at the path Vite builds for', () => {
    const url = new URL(serverUrl);
    expect(url.protocol).toBe('https:');
    expect(url.pathname).toBe(field(read('vite.config.ts'), 'base'));
  });

  test('has a fallback page for when the hosted game fails to load', () => {
    expect(errorPath).toBeTruthy();
    // Vite copies public/ into webDir, which `cap sync` puts into the APK.
    const html = readFileSync(join(root, 'public', errorPath), 'utf8');
    expect(html).toContain('id="retry"');
    expect(html).toContain(`'${serverUrl}'`);
  });

  test('fallback page is self-contained (Capacitor serves only that one file locally)', () => {
    const html = readFileSync(join(root, 'public', errorPath), 'utf8');
    expect(html).not.toMatch(/<script[^>]+src=/i);
    expect(html).not.toMatch(/<link[^>]+href=/i);
    expect(html).not.toMatch(/<img/i);
    expect(html).not.toMatch(/url\(/i);
  });
});
