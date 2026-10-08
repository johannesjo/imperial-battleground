// Daily Horde: one seeded run per UTC day for everyone, with a leaderboard of first finished runs.
// See supabase/migrations/0006_horde_daily.sql and docs/online-play.md, "Daily March leaderboard".
import { ensureAuth, getSupabaseClient, withRetry } from './online';
import type { HordeCommanderId } from './horde';

/** Today's UTC date as YYYY-MM-DD: the day's seed and leaderboard key. */
export const dailyKey = (now = new Date()) => now.toISOString().slice(0, 10);

export interface DailyEntry {
  readonly place: number;
  readonly name: string;
  readonly commander: HordeCommanderId;
  readonly waves: number;
  readonly lost: number;
  readonly mine: boolean;
}

const SUBMITTED_KEY = 'ib-daily-submitted';
/** Sign-in and each request get this long; a hung connection must not leave the board loading. */
const AUTH_TIMEOUT_MS = 6000;
const REQUEST_TIMEOUT_MS = 8000;

/** The day this device last recorded a daily run; later runs that day are practice. */
export function dailySubmitted(day: string): boolean {
  try { return localStorage.getItem(SUBMITTED_KEY) === day; } catch { return false; }
}

/** Resolves to `fallback` when `promise` rejects or takes longer than `ms`. */
export function settleWithin<T>(promise: PromiseLike<T>, ms: number, fallback: T): Promise<T> {
  return new Promise(resolve => {
    const timer = setTimeout(() => resolve(fallback), ms);
    Promise.resolve(promise).then(value => { clearTimeout(timer); resolve(value); },
      () => { clearTimeout(timer); resolve(fallback); });
  });
}

/** Keeps a reported result inside the table's checks in 0006 (waves 0–10, losses 0–500, whole numbers). */
export function dailyResult(waves: number, lost: number): { waves: number; lost: number } {
  const clamp = (value: number, max: number) => Math.min(max, Math.max(0, Math.floor(Number.isFinite(value) ? value : 0)));
  return { waves: clamp(waves, 10), lost: clamp(lost, 500) };
}

/** Turns board rows from the server into entries, dropping any that are malformed. */
export function parseDailyBoard(data: unknown): DailyEntry[] | null {
  if (!Array.isArray(data)) return null;
  return data.filter((row): row is Record<string, unknown> => !!row && typeof row === 'object')
    .map(row => ({ place: Number(row.place), name: String(row.name ?? ''), commander: row.commander as HordeCommanderId,
      waves: Number(row.waves), lost: Number(row.lost), mine: row.mine === true }))
    .filter(entry => Number.isInteger(entry.place) && entry.place > 0 && !!entry.name);
}

/** Records the run unless one is already on the board for that day. Returns false when it could not
 *  be recorded (offline, signed out, or refused); never throws. */
export async function submitDaily(day: string, commander: HordeCommanderId, waves: number, lost: number): Promise<boolean> {
  try {
    if (!await settleWithin(ensureAuth(), AUTH_TIMEOUT_MS, null)) return false;
    const result = dailyResult(waves, lost);
    const { error } = await withRetry(() => getSupabaseClient().rpc('ib_horde_daily_submit',
      { p_day: day, p_commander: commander, p_waves: result.waves, p_lost: result.lost }).abortSignal(AbortSignal.timeout(REQUEST_TIMEOUT_MS)));
    if (error) { console.warn('Daily run not recorded', error); return false; }
  } catch (error) {
    console.warn('Daily run not recorded', error);
    return false;
  }
  try { localStorage.setItem(SUBMITTED_KEY, day); } catch { /* the server still keeps the first run */ }
  return true;
}

/** The day's leaderboard, or null when it cannot be reached; never throws. */
export async function fetchDailyBoard(day: string): Promise<DailyEntry[] | null> {
  try {
    // Signed in, the caller's own row is marked; without a session the board still reads anonymously.
    await settleWithin(ensureAuth(), AUTH_TIMEOUT_MS, null);
    const request = withRetry(() => getSupabaseClient().rpc('ib_horde_daily_board', { p_day: day })
      .abortSignal(AbortSignal.timeout(REQUEST_TIMEOUT_MS)), 2);
    // The client waits for its session before sending, which the abort signal doesn't cover.
    const result = await settleWithin(request, REQUEST_TIMEOUT_MS * 2 + 2000, null);
    return !result || result.error ? null : parseDailyBoard(result.data);
  } catch (error) {
    console.warn('Daily board unavailable', error);
    return null;
  }
}
