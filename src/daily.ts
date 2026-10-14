// Daily Horde: one seeded run per UTC day for everyone, with a leaderboard of first attempts.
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
  /** Waves fought again; boards from before retries were counted report none. */
  readonly retries: number;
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

/** Keeps a reported result inside the table's checks in 0006 and 0012 (waves 0–10, losses 0–500, retries 0–1000, whole numbers). */
export function dailyResult(waves: number, lost: number, retries = 0): { waves: number; lost: number; retries: number } {
  const clamp = (value: number, max: number) => Math.min(max, Math.max(0, Math.floor(Number.isFinite(value) ? value : 0)));
  return { waves: clamp(waves, 10), lost: clamp(lost, 500), retries: clamp(retries, 1000) };
}

/** Turns board rows from the server into entries, dropping any that are malformed. */
export function parseDailyBoard(data: unknown): DailyEntry[] | null {
  if (!Array.isArray(data)) return null;
  return data.filter((row): row is Record<string, unknown> => !!row && typeof row === 'object')
    .map(row => ({ place: Number(row.place), name: String(row.name ?? ''), commander: row.commander as HordeCommanderId,
      waves: Number(row.waves), lost: Number(row.lost), retries: Number.isSafeInteger(row.retries) ? Number(row.retries) : 0, mine: row.mine === true }))
    .filter(entry => Number.isInteger(entry.place) && entry.place > 0 && !!entry.name);
}

export type DailyOutcome = 'recorded' | 'already' | 'offline' | 'expired';

/** Records the run unless one is already on the board for that day: 'already' when the server kept an
 *  earlier run, 'offline' when it could not be reached or refused it. Never throws. */
export async function submitDaily(day: string, commander: HordeCommanderId, waves: number, lost: number, retries = 0): Promise<DailyOutcome> {
  try {
    if (!await settleWithin(ensureAuth(), AUTH_TIMEOUT_MS, null)) return 'offline';
    const { waves: w, lost: l, retries: r } = dailyResult(waves, lost, retries);
    const send = (args: Record<string, unknown>) => settleWithin(withRetry(() => getSupabaseClient().rpc('ib_horde_daily_submit', args)
      .abortSignal(AbortSignal.timeout(REQUEST_TIMEOUT_MS))), REQUEST_TIMEOUT_MS * 3 + 2000, null);
    // The client waits for its session before sending, which the abort signal doesn't cover.
    let result = await send({ p_day: day, p_commander: commander, p_waves: w, p_lost: l, p_retries: r });
    // A backend from before 0012 has no retries argument (PostgREST: no such function); it still takes the run.
    if (result?.error?.code === 'PGRST202') result = await send({ p_day: day, p_commander: commander, p_waves: w, p_lost: l });
    if (!result || result.error) { console.warn('Daily run not recorded', result?.error); return 'offline'; }
    try { localStorage.setItem(SUBMITTED_KEY, day); } catch { /* the server still keeps the first run */ }
    return result.data === false ? 'already' : 'recorded';
  } catch (error) {
    console.warn('Daily run not recorded', error);
    return 'offline';
  }
}

/** The board attempt's progress. Wave checkpoints resume it after a reload or defeat;
 *  this record is submitted only at completion or deliberate abandonment. */
interface DailyRecord { readonly day: string; readonly commander: HordeCommanderId; readonly waves: number; readonly lost: number; readonly retries?: number }
const RECORD_KEY = 'ib-daily-record';

function readRecord(): DailyRecord | null {
  try {
    const value = JSON.parse(localStorage.getItem(RECORD_KEY) ?? 'null');
    return value && typeof value.day === 'string' && typeof value.commander === 'string' ? value : null;
  } catch { return null; }
}
function writeRecord(record: DailyRecord | null) {
  try { if (record) localStorage.setItem(RECORD_KEY, JSON.stringify(record)); else localStorage.removeItem(RECORD_KEY); } catch { /* best effort */ }
}

/** Whether a run started now would count for the day's board. */
export const dailyCounts = (day: string) => !dailySubmitted(day) && readRecord()?.day !== day;

/** Starts the day's board run with nothing cleared yet. */
export function beginDailyRecord(day: string, commander: HordeCommanderId) {
  writeRecord({ day, commander, waves: 0, lost: 0 });
}

/** Keeps the board run's progress after each wave. */
export function updateDailyRecord(day: string, waves: number, lost: number, retries?: number) {
  const record = readRecord();
  if (record?.day === day) writeRecord({ ...record, waves, lost, ...retries !== undefined ? { retries } : {} });
}

/** Sends a board run still waiting on the device: an unfinished one, or one sent while offline.
 *  Records too old for the server's window are dropped. Null when nothing was waiting. */
export async function flushDailyRecord(today = dailyKey()): Promise<DailyOutcome | null> {
  const record = readRecord();
  if (!record) return null;
  const age = (Date.parse(today) - Date.parse(record.day)) / 86400000;
  if (!(age >= -1 && age <= 1)) { writeRecord(null); return 'expired'; }
  const outcome = await submitDaily(record.day, record.commander, record.waves, record.lost, record.retries ?? 0);
  if (outcome !== 'offline' && readRecord()?.day === record.day) writeRecord(null);
  return outcome;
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
