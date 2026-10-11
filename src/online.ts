// Supabase client, anonymous auth, and share links for online matches.
// Same setup as 7 seconds: anon key in the bundle, row-level security on `auth.uid()`.
import { createClient, type SupabaseClient } from '@supabase/supabase-js';

// Defaults to the 7 seconds project (tables here are prefixed `ib_` so both games can share it).
// Override per build with VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY.
const env = (import.meta as ImportMeta & { env?: Record<string, string | undefined> }).env ?? {};
export const SUPABASE_URL = env.VITE_SUPABASE_URL ?? 'https://puoxmqovckvfoqyihasl.supabase.co';
// Full JWT form required — the short `sb_publishable_*` format breaks Realtime subscriptions.
export const SUPABASE_KEY = env.VITE_SUPABASE_ANON_KEY ?? 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InB1b3htcW92Y2t2Zm9xeWloYXNsIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzI5MDM4NjksImV4cCI6MjA4ODQ3OTg2OX0.6rg48T_ddfzj_0-TKwluvxMpTQgSj9aqzyTRMFkHFT4';

let sharedClient: SupabaseClient | null = null;

/** Shared client — one WebSocket for every subscription. */
export function getSupabaseClient(): SupabaseClient {
  sharedClient ??= createClient(SUPABASE_URL, SUPABASE_KEY);
  return sharedClient;
}

let authPromise: Promise<string | null> | null = null;

/** Anonymous sign-in gives every player a stable `auth.uid()` for RLS without a login screen.
 *  The session persists in localStorage. Returns null when auth is unavailable (offline). */
export function ensureAuth(): Promise<string | null> {
  authPromise ??= signIn();
  return authPromise;
}

async function signIn(): Promise<string | null> {
  const client = getSupabaseClient();
  try {
    const { data: { session } } = await client.auth.getSession();
    if (session?.user) return session.user.id;
    const { data, error } = await client.auth.signInAnonymously();
    if (error || !data.user) throw error ?? new Error('No user');
    return data.user.id;
  } catch (error) {
    console.warn('Online sign-in failed', error);
    authPromise = null; // allow a later retry
    return null;
  }
}

/** Characters without look-alikes (l, 1, o, 0). */
const ROOM_CHARS = 'abcdefghijkmnpqrstuvwxyz23456789';

export function generateMatchId(): string {
  // 32 divides 256, so `b % 32` is uniform.
  return Array.from(crypto.getRandomValues(new Uint8Array(6)), b => ROOM_CHARS[b % ROOM_CHARS.length]).join('');
}

const MATCH_PARAM = 'match';

export function matchShareUrl(id: string): string {
  const url = new URL(window.location.href);
  url.searchParams.set(MATCH_PARAM, id);
  url.searchParams.delete('ranked');
  return url.toString();
}

export function matchIdFromUrl(): string | null {
  const id = new URLSearchParams(window.location.search).get(MATCH_PARAM);
  return id && /^[a-z2-9]{6}$/.test(id) ? id : null;
}

/** Keep the current match in the address bar so a reload resumes it. */
export function setMatchInUrl(id: string | null, ranked = false): void {
  const url = new URL(window.location.href);
  if (id) url.searchParams.set(MATCH_PARAM, id); else url.searchParams.delete(MATCH_PARAM);
  if (id && ranked) url.searchParams.set('ranked', '1'); else url.searchParams.delete('ranked');
  history.replaceState(null, '', url);
}

interface PgResult { error: { message?: string; code?: string } | null }
// Deterministic failures (unique/RLS/guard/data errors) never succeed on retry.
// 42703 / PGRST204: a column this database doesn't have yet (a migration not applied);
// PGRST202: a function signature it doesn't have yet.
const PERMANENT = /^(23505|23503|23514|42501|42703|P0001|22\d\d\d|PGRST1\d\d|PGRST202|PGRST204)$/;

/** Retry transient Supabase failures (network blips, 5xx) with backoff. */
/** Errors a retry can't fix: constraint, RLS or trigger rejections and malformed requests. */
export const isPermanentError = (code: string | undefined): boolean => PERMANENT.test(code ?? '');

export async function withRetry<T extends PgResult>(run: () => PromiseLike<T>, attempts = 3): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      const result = await run();
      if (!result.error || isPermanentError(result.error.code) || attempt >= attempts) return result;
    } catch (error) {
      if (attempt >= attempts) throw error;
    }
    await new Promise(resolve => setTimeout(resolve, 300 * 2 ** attempt * (0.75 + Math.random() / 2)));
  }
}
