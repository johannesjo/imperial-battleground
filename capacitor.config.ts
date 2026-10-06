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
  },
  plugins: {
    // Android 15+ draws the WebView edge-to-edge; the page offsets itself with the injected safe-area insets.
    // DARK keeps the status bar icons light on the dark app background.
    SystemBars: { style: 'DARK', insetsHandling: 'css' },
  },
};

export default config;
