// Daily Horde: one seeded run per UTC day for everyone, with a leaderboard of first finished runs.
// See supabase/migrations/0006_horde_daily.sql.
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

/** The day this device last recorded a daily run; later runs that day are practice. */
export function dailySubmitted(day: string): boolean {
  try { return localStorage.getItem(SUBMITTED_KEY) === day; } catch { return false; }
}

/** Records the run unless one is already on the board for that day. Returns false when offline. */
export async function submitDaily(day: string, commander: HordeCommanderId, waves: number, lost: number): Promise<boolean> {
  if (!await ensureAuth()) return false;
  const { error } = await withRetry(() => getSupabaseClient().rpc('ib_horde_daily_submit',
    { p_day: day, p_commander: commander, p_waves: waves, p_lost: lost }));
  if (error) { console.warn('Daily run not recorded', error); return false; }
  try { localStorage.setItem(SUBMITTED_KEY, day); } catch { /* the server still keeps the first run */ }
  return true;
}

/** The day's leaderboard, or null when it cannot be reached. */
export async function fetchDailyBoard(day: string): Promise<DailyEntry[] | null> {
  await ensureAuth(); // Signed in, the caller's own row is marked.
  const { data, error } = await withRetry(() => getSupabaseClient().rpc('ib_horde_daily_board', { p_day: day }));
  if (error || !Array.isArray(data)) return null;
  return data.map(row => ({ place: Number(row.place), name: String(row.name), commander: row.commander as HordeCommanderId,
    waves: Number(row.waves), lost: Number(row.lost), mine: !!row.mine }));
}
