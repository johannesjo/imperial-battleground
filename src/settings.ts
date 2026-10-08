// src/settings.ts
// Opt-in pacing preferences, kept per device. Storage may be unavailable (private mode), so it never throws.

export interface Settings {
  /** Shorter assault animations that a tap can skip. */
  quickBattles: boolean;
  /** End the turn on its own once no regiment has an order left to give. */
  autoEndTurn: boolean;
}

const KEY = 'imperial-battleground:settings';
export const DEFAULT_SETTINGS: Settings = { quickBattles: false, autoEndTurn: false };

/** Quick battles play assaults at this share of their full length. */
export const QUICK_BATTLE_SCALE = 0.55;
/** Pause after the last order before an automatic end of turn, leaving room to undo. */
export const AUTO_END_DELAY = 1200;

export function loadSettings(storage: Pick<Storage, 'getItem'> | undefined = globalThis.localStorage): Settings {
  try {
    const saved = JSON.parse(storage?.getItem(KEY) ?? 'null') as Partial<Settings> | null;
    return {
      quickBattles: saved?.quickBattles === true,
      autoEndTurn: saved?.autoEndTurn === true,
    };
  } catch { return { ...DEFAULT_SETTINGS }; }
}

export function saveSettings(settings: Settings, storage: Pick<Storage, 'setItem'> | undefined = globalThis.localStorage): void {
  try { storage?.setItem(KEY, JSON.stringify(settings)); } catch { /* kept for this session only */ }
}

/** Assault length in milliseconds for the chosen pacing. */
export function attackDuration(base: number, quick: boolean): number {
  return quick ? Math.round(base * QUICK_BATTLE_SCALE) : base;
}
