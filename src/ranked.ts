// Android identity and the server-authoritative ranked API. Casual sessions stay separate.
import { Capacitor, registerPlugin } from '@capacitor/core';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { SUPABASE_KEY, SUPABASE_URL } from './online';

interface RankedIdentity {
  isAvailable(): Promise<{ available: boolean }>;
  signIn(): Promise<{ idToken: string; nonce: string; serverAuthCode: string }>;
}
const identity = registerPlugin<RankedIdentity>('RankedIdentity');
let client: SupabaseClient | undefined;
export function getRankedClient(): SupabaseClient {
  return client ??= createClient(SUPABASE_URL, SUPABASE_KEY, { auth: { storageKey: 'ib-ranked-auth' } });
}
export interface RankedProfile { display_name: string; rating: number; games: number; wins: number; losses: number }
export interface RankedBattle { id: string; scenario: number; status: string }
export interface RankedAccount { profile: RankedProfile | null; matches: RankedBattle[] }

export async function rankedAvailable(): Promise<boolean> {
  if (Capacitor.getPlatform() !== 'android' || !Capacitor.isPluginAvailable('RankedIdentity')) return false;
  try { return (await identity.isAvailable()).available; } catch { return false; }
}
export class RankedError extends Error {
  constructor(message: string, readonly retryable: boolean) { super(message); }
}

export async function rankedRequest<T>(action: string, params: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await getRankedClient().functions.invoke('ib-ranked', { body: { action, ...params } });
  if (!error) return data as T;
  const response = error.context instanceof Response ? error.context : null;
  let message = 'Ranked play is unavailable. Check your connection and try again.';
  if (response) {
    const body = await response.clone().json().catch(() => null) as { error?: unknown } | null;
    if (typeof body?.error === 'string') message = body.error;
  }
  throw new RankedError(message, !response || response.status >= 500 || response.status === 429);
}

export async function signInRanked(): Promise<RankedProfile> {
  if (!await rankedAvailable()) throw new Error('Ranked play requires the configured Android app.');
  const { idToken, nonce, serverAuthCode } = await identity.signIn();
  const { error } = await getRankedClient().auth.signInWithIdToken({ provider: 'google', token: idToken, nonce });
  if (error) throw new Error('Google sign-in failed. Please try again.');
  // A Play Games code is single-use: never automatically retry this exchange.
  const { profile } = await rankedRequest<{ profile: RankedProfile }>('profile', { serverAuthCode });
  return profile;
}

export function rankedInviteId(value: string): string | null {
  const input = value.trim();
  if (/^[a-z2-9]{6}$/.test(input)) return input;
  try {
    const id = new URL(input).searchParams.get('match');
    return id && /^[a-z2-9]{6}$/.test(id) ? id : null;
  } catch { return null; }
}
