// src/battle-save.ts
// The Solo or Pass & Play battle in progress, kept on this device so it survives Android closing the app.
// It is stored as the battle's replay and rebuilt through replayBattle, so a damaged save is rejected whole.
import { replayBattle, stateFingerprint, type BattleReplay } from './commands';
import { reserveUnitIds } from './game-state';
import { DIFFICULTIES } from './settings';
import type { AIDifficulty } from './ai';
import type { AssaultHighlight } from './battle-summary';
import { RULES_VERSION, type GameState } from './types';

export interface BattleSave {
  readonly version: 1;
  readonly mode: 'solo' | 'local';
  readonly difficulty: AIDifficulty;
  /** Shown on the menu's Resume card only; the battle itself comes from the replay. */
  readonly turn: number;
  readonly replay: BattleReplay;
  /** Saved on the "tap to begin your turn" screen before any order: the replay holds the turn that follows it. */
  readonly handoff?: boolean;
  readonly strongest: AssaultHighlight | null;
  readonly bestBlue: AssaultHighlight | null;
}

export interface ResumedBattle {
  readonly save: BattleSave;
  /** Every state of the battle: the opening line-up first, the position to resume last. */
  readonly frames: GameState[];
}

type StorageAccess = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
const KEY = 'ib-battle-save';
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const integer = (v: unknown, min: number, max: number) => Number.isSafeInteger(v) && Number(v) >= min && Number(v) <= max;
const amount = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v >= 0;

export function validHighlight(v: unknown): v is AssaultHighlight | null {
  return v === null || (object(v) && (v.player === 1 || v.player === 2) && integer(v.turn, 1, 10000) && typeof v.target === 'string'
    && v.target.length <= 3 && amount(v.damage) && amount(v.casualties));
}

function header(value: unknown): value is BattleSave {
  return object(value) && value.version === 1 && (value.mode === 'solo' || value.mode === 'local')
    && DIFFICULTIES.includes(value.difficulty as AIDifficulty) && integer(value.turn, 1, 10000)
    && (value.handoff === undefined || typeof value.handoff === 'boolean')
    && validHighlight(value.strongest) && validHighlight(value.bestBlue) && object(value.replay)
    // A save from other rules cannot be replayed: no Resume card for it.
    && value.replay.rules === RULES_VERSION;
}

/** The replay to save for `state`: the recorded one, or a fresh one when nothing has been ordered yet. Pass & Play
 *  reaches its first handoff before any order; that is saved as the turn it leads to (see BattleSave.handoff). */
export function battleReplay(recorded: BattleReplay | null, state: GameState): BattleReplay | null {
  if (recorded) return recorded;
  if (state.phase !== 'playing' && state.phase !== 'handoff') return null;
  const initial = structuredClone({ ...state, phase: 'playing' as const, selectedSquare: null, combatLog: [] });
  return { version: 2, rules: RULES_VERSION, initial, commands: [], final: stateFingerprint(initial) };
}

/** What the Resume card shows, without replaying the battle. */
export function battleSaveSummary(storage?: Pick<Storage, 'getItem'>): Pick<BattleSave, 'mode' | 'difficulty' | 'turn'> | null {
  try {
    const value: unknown = JSON.parse((storage ?? localStorage).getItem(KEY) ?? 'null');
    return header(value) ? { mode: value.mode, difficulty: value.difficulty, turn: value.turn } : null;
  } catch { return null; }
}

/** The saved battle, replayed and checked; null when there is none, or it is damaged or from other rules. */
export function loadBattleSave(storage?: StorageAccess): ResumedBattle | null {
  try {
    const value: unknown = JSON.parse((storage ?? localStorage).getItem(KEY) ?? 'null');
    if (!header(value)) return null;
    const frames = replayBattle(value.replay);
    const last = frames.at(-1)!;
    if (last.phase !== 'playing' && last.phase !== 'handoff') return null;
    // Back to the handoff screen it was saved on; tapping it begins the turn exactly as before.
    if (value.handoff && frames.length === 1) frames[0] = { ...last, phase: 'handoff' };
    // No regiment joins mid-battle, so the opening line-up holds every id in use.
    const opening = frames[0]!;
    reserveUnitIds([...opening.grid.flat().flatMap(sq => sq.units), ...opening.p1Reserve, ...opening.p2Reserve]);
    return { save: value, frames };
  } catch { return null; }
}

/** Failure leaves the battle playable; it just cannot be resumed after the app closes. */
export function writeBattleSave(save: BattleSave | null, storage?: StorageAccess): boolean {
  try {
    const target = storage ?? localStorage;
    if (save) target.setItem(KEY, JSON.stringify(save));
    else target.removeItem(KEY);
    return true;
  } catch {
    // Storage full: an older position must not stay behind to be resumed in place of this one.
    try { (storage ?? localStorage).removeItem(KEY); } catch { /* nothing more to do */ }
    return false;
  }
}
