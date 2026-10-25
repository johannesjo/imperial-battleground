// src/settings.ts
// Opt-in pacing preferences and the solo opponent, kept per device. Storage may be unavailable (private mode), so it never throws.
import type { AIDifficulty } from './ai';

export interface Settings {
  /** Shorter assault animations that a tap can skip. */
  quickBattles: boolean;
  /** End the turn on its own once no regiment has an order left to give. */
  autoEndTurn: boolean;
  /** Strength of the computer in solo battles and ordinary Horde runs (never the Daily March). */
  difficulty: AIDifficulty;
  /** Deal Command Cards in new Solo and Pass & Play battles. */
  commandCards: boolean;
  /** Fight new Solo and Pass & Play battles on the Open Field: a 5×5 board with charge shoves and long guns. */
  openField: boolean;
  /** Battle sounds; browsers still wait for the first tap to start them. */
  sound: boolean;
  /** Short vibrations on hits, your turn and the result. On unless turned off. */
  haptics: boolean;
}

export const DIFFICULTIES: readonly AIDifficulty[] = ['recruit', 'veteran', 'marshal', 'emperor'];

const KEY = 'imperial-battleground:settings';
export const DEFAULT_SETTINGS: Settings = { quickBattles: false, autoEndTurn: false, difficulty: 'veteran', commandCards: false, openField: false, sound: false, haptics: true };

/** Quick battles play assaults at this share of their full length. */
export const QUICK_BATTLE_SCALE = 0.55;
/** Pause after the last order before an automatic end of turn, leaving room to undo. */
export const AUTO_END_DELAY = 1200;

/** Reading `localStorage` itself can throw on storage-blocked origins, so it is resolved inside the guard. */
export function loadSettings(storage?: Pick<Storage, 'getItem'>): Settings {
  try {
    const saved = JSON.parse((storage ?? globalThis.localStorage)?.getItem(KEY) ?? 'null') as Partial<Settings> | null;
    return {
      quickBattles: saved?.quickBattles === true,
      autoEndTurn: saved?.autoEndTurn === true,
      difficulty: DIFFICULTIES.find(level => level === saved?.difficulty) ?? DEFAULT_SETTINGS.difficulty,
      commandCards: saved?.commandCards === true,
      openField: saved?.openField === true,
      sound: saved?.sound === true,
      haptics: saved?.haptics !== false,
    };
  } catch { return { ...DEFAULT_SETTINGS }; }
}

export function saveSettings(settings: Settings, storage?: Pick<Storage, 'setItem'>): void {
  try { (storage ?? globalThis.localStorage)?.setItem(KEY, JSON.stringify(settings)); } catch { /* kept for this session only */ }
}

/** Assault length in milliseconds for the chosen pacing. */
export function attackDuration(base: number, quick: boolean): number {
  return quick ? Math.round(base * QUICK_BATTLE_SCALE) : base;
}
