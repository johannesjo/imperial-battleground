import { describe, expect, test } from 'bun:test';
import { attackDuration, DEFAULT_SETTINGS, loadSettings, QUICK_BATTLE_SCALE, saveSettings } from '../settings';

function memoryStorage() {
  const items = new Map<string, string>();
  return { getItem: (key: string) => items.get(key) ?? null, setItem: (key: string, value: string) => { items.set(key, value); } };
}

describe('pacing settings', () => {
  test('are off until the player opts in', () => {
    expect(loadSettings(memoryStorage())).toEqual(DEFAULT_SETTINGS);
    expect(DEFAULT_SETTINGS).toEqual({ quickBattles: false, autoEndTurn: false, difficulty: 'veteran', commandCards: false, openField: false, sound: false, haptics: true });
  });

  test('round-trip through storage', () => {
    const storage = memoryStorage();
    saveSettings({ quickBattles: true, autoEndTurn: true, difficulty: 'marshal', commandCards: true, openField: true, sound: true, haptics: false }, storage);
    expect(loadSettings(storage)).toEqual({ quickBattles: true, autoEndTurn: true, difficulty: 'marshal', commandCards: true, openField: true, sound: true, haptics: false });
  });

  test('older saves keep haptics on and sound off', () => {
    expect(loadSettings({ getItem: () => '{"quickBattles":true}' })).toMatchObject({ sound: false, haptics: true });
  });

  test('keep the solo opponent from older saves and reject unknown levels', () => {
    expect(loadSettings({ getItem: () => '{"quickBattles":true}' }).difficulty).toBe('veteran');
    expect(loadSettings({ getItem: () => '{"difficulty":"recruit"}' }).difficulty).toBe('recruit');
    expect(loadSettings({ getItem: () => '{"difficulty":"godlike"}' }).difficulty).toBe('veteran');
  });

  test('fall back to defaults when storage is corrupt or unavailable', () => {
    expect(loadSettings({ getItem: () => '{not json' })).toEqual(DEFAULT_SETTINGS);
    expect(loadSettings({ getItem: () => { throw new Error('blocked'); } })).toEqual(DEFAULT_SETTINGS);
    expect(() => saveSettings(DEFAULT_SETTINGS, { setItem: () => { throw new Error('full'); } })).not.toThrow();
  });

  test('survive a localStorage getter that throws', () => {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, get: () => { throw new Error('SecurityError'); } });
    try {
      expect(loadSettings()).toEqual(DEFAULT_SETTINGS);
      expect(() => saveSettings(DEFAULT_SETTINGS)).not.toThrow();
    } finally {
      if (descriptor) Object.defineProperty(globalThis, 'localStorage', descriptor);
      else delete (globalThis as { localStorage?: Storage }).localStorage;
    }
  });

  test('quick battles shorten assaults only when enabled', () => {
    expect(attackDuration(2400, false)).toBe(2400);
    expect(attackDuration(2400, true)).toBe(Math.round(2400 * QUICK_BATTLE_SCALE));
  });
});
