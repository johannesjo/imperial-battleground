// src/horde-records.ts
// Horde records on this device, per opponent level: the best run, each commander's best and wins,
// and the glory levels unlocked by winning. Storage may be unavailable, so nothing here throws.
import type { AIDifficulty } from './ai';
import { DIFFICULTIES } from './settings';
import { HORDE_COMMANDERS, HORDE_FINAL_WAVE, MAX_GLORY, type HordeCommanderId } from './horde';

export interface CommanderRecord { readonly best: number; readonly wins: number }
export interface LevelRecord {
  /** Most waves cleared by any run at this level, Daily March included (it faces the Veteran). */
  readonly best: number;
  /** Highest glory level a run has been won at, or -1 before the first win. */
  readonly won: number;
  readonly commanders: Partial<Record<HordeCommanderId, CommanderRecord>>;
}
export interface HordeRecords {
  readonly levels: Partial<Record<AIDifficulty, LevelRecord>>;
  /** The glory level last chosen for a new run. */
  readonly glory: number;
}

const KEY = 'ib-horde-records';
/** The single best score kept before records were split by level; it counts as the default level's. */
const OLD_BEST_KEY = 'ib-horde-best';
type StorageAccess = Pick<Storage, 'getItem' | 'setItem'>;
const EMPTY_LEVEL: LevelRecord = { best: 0, won: -1, commanders: {} };
const whole = (v: unknown, min: number, max: number, fallback: number) =>
  Number.isSafeInteger(v) && Number(v) >= min && Number(v) <= max ? Number(v) : fallback;

function parseLevel(value: unknown): LevelRecord {
  if (!value || typeof value !== 'object') return EMPTY_LEVEL;
  const level = value as Record<string, unknown>, commanders: Partial<Record<HordeCommanderId, CommanderRecord>> = {};
  const saved = level.commanders && typeof level.commanders === 'object' ? level.commanders as Record<string, unknown> : {};
  for (const id of Object.keys(HORDE_COMMANDERS) as HordeCommanderId[]) {
    const record = saved[id] as Record<string, unknown> | undefined;
    if (record && typeof record === 'object') commanders[id] = { best: whole(record.best, 0, HORDE_FINAL_WAVE, 0), wins: whole(record.wins, 0, 1e6, 0) };
  }
  return { best: whole(level.best, 0, HORDE_FINAL_WAVE, 0), won: whole(level.won, -1, MAX_GLORY, -1), commanders };
}

export function loadHordeRecords(storage?: StorageAccess): HordeRecords {
  try {
    const target = storage ?? localStorage;
    const saved = JSON.parse(target.getItem(KEY) ?? 'null') as Record<string, unknown> | null;
    const levels: Partial<Record<AIDifficulty, LevelRecord>> = {};
    for (const level of DIFFICULTIES) {
      const record = saved?.levels && typeof saved.levels === 'object' ? (saved.levels as Record<string, unknown>)[level] : undefined;
      if (record) levels[level] = parseLevel(record);
    }
    const oldBest = whole(Number(target.getItem(OLD_BEST_KEY)), 0, HORDE_FINAL_WAVE, 0);
    if (!saved && oldBest) levels.veteran = { ...EMPTY_LEVEL, best: oldBest, won: oldBest >= HORDE_FINAL_WAVE ? 0 : -1 };
    return { levels, glory: whole(saved?.glory, 0, MAX_GLORY, 0) };
  } catch { return { levels: {}, glory: 0 }; }
}

export function saveHordeRecords(records: HordeRecords, storage?: StorageAccess): void {
  try { (storage ?? localStorage).setItem(KEY, JSON.stringify(records)); } catch { /* kept for this session only */ }
}

export const levelRecord = (records: HordeRecords, level: AIDifficulty): LevelRecord => records.levels[level] ?? EMPTY_LEVEL;
/** The highest glory level a new run at this opponent level may choose. */
export const unlockedGlory = (records: HordeRecords, level: AIDifficulty) => Math.min(MAX_GLORY, levelRecord(records, level).won + 1);

/** Adds a finished run. A win unlocks the glory level above the one it was won at. */
export function recordHordeRun(records: HordeRecords, run: { level: AIDifficulty; commander?: HordeCommanderId; cleared: number; glory?: number }):
    { records: HordeRecords; newBest: boolean; unlocked: number | null } {
  const before = levelRecord(records, run.level), won = run.cleared >= HORDE_FINAL_WAVE, glory = run.glory ?? 0;
  const commanders = { ...before.commanders };
  if (run.commander) {
    const record = commanders[run.commander] ?? { best: 0, wins: 0 };
    commanders[run.commander] = { best: Math.max(record.best, run.cleared), wins: record.wins + (won ? 1 : 0) };
  }
  const after: LevelRecord = { best: Math.max(before.best, run.cleared), won: won ? Math.max(before.won, glory) : before.won, commanders };
  const next = { ...records, levels: { ...records.levels, [run.level]: after } };
  const unlocked = unlockedGlory(next, run.level) > unlockedGlory(records, run.level) ? unlockedGlory(next, run.level) : null;
  return { records: next, newBest: run.cleared > before.best, unlocked };
}
