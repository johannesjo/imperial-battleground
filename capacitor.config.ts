import type { CapacitorConfig } from '@capacitor/cli';

// Match 7-seconds: the Android shell loads the latest GitHub Pages deployment.
const config: CapacitorConfig = {
  appId: 'io.github.johannesjo.imperialbattleground',
  appName: 'Imperial Battleground',
  webDir: 'dist',
  backgroundColor: '#101b19',
  server: {
    url: 'https://johannesjo.github.io/imperial-battleground/',
    cleartext: false,
    // Shown from the APK when the hosted game can't load (offline, or the site returns 404/5xx),
    // instead of a blank WebView error page. Must stay self-contained: see public/offline.html.
    errorPath: 'offline.html',
  },
  plugins: {
    // Android 15+ draws the WebView edge-to-edge; the page offsets itself with the injected safe-area insets.
    // DARK keeps the status bar icons light on the dark app background.
    SystemBars: { style: 'DARK', insetsHandling: 'css' },
  },
};

export default config;
