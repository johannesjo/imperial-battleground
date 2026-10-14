// Turn alerts: a notification when an online battle waits on this player, sent by the server
// (migration 0011, Edge Function ib-notify) through Firebase Cloud Messaging. Android app only: the
// TurnAlerts plugin supplies the device token and reports taps. The token is registered for each
// Supabase user this device plays as: the casual guest and, when signed in, the ranked account.
// See docs/turn-alerts.md.
import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import type { SupabaseClient } from '@supabase/supabase-js';
import { getSupabaseClient, withRetry } from './online';
import { getRankedClient } from './ranked';

export type AlertPermission = 'granted' | 'denied' | 'prompt' | 'prompt-with-rationale';
/** The player's choice on this device; null until they answer the offer. */
export type AlertPreference = 'on' | 'off' | null;
export interface OpenedAlert { match: string; ranked: boolean }

interface TurnAlertsPlugin {
  isAvailable(): Promise<{ available: boolean }>;
  checkPermissions(): Promise<{ notifications: AlertPermission }>;
  requestPermissions(): Promise<{ notifications: AlertPermission }>;
  register(): Promise<{ token: string }>;
  unregister(): Promise<void>;
  openSettings(): Promise<void>;
  addListener(event: 'alertOpened', listener: (alert: OpenedAlert) => void): Promise<PluginListenerHandle>;
}
/** The native side: the plugin, and whether this app has it. Tests swap in their own. */
export const bridge = {
  plugin: registerPlugin<TurnAlertsPlugin>('TurnAlerts') as TurnAlertsPlugin,
  native: () => Capacitor.getPlatform() === 'android' && Capacitor.isPluginAvailable('TurnAlerts'),
};

const PREFERENCE_KEY = 'ib-turn-alerts';
/** The token last registered, so it can still be withdrawn after Android stops handing it out. */
const TOKEN_KEY = 'ib-turn-alerts-token';

// Storage may be unavailable (private mode); then the choice lasts for this session only.
export function loadPreference(storage?: Pick<Storage, 'getItem'>): AlertPreference {
  try {
    const value = (storage ?? globalThis.localStorage)?.getItem(PREFERENCE_KEY);
    return value === 'on' || value === 'off' ? value : null;
  } catch { return null; }
}
function save(key: string, value: string | null) {
  try { if (value === null) localStorage.removeItem(key); else localStorage.setItem(key, value); } catch { /* this session only */ }
}
function storedToken(): string | null {
  try { return localStorage.getItem(TOKEN_KEY); } catch { return null; }
}

/** Offer alerts once, to someone who hasn't answered yet and hasn't blocked notifications for the app. */
export function shouldOffer(preference: AlertPreference, permission: AlertPermission): boolean {
  return preference === null && permission !== 'denied';
}

/** On means asked for and allowed; turned on but blocked in Android settings is its own state. */
export type AlertState = 'on' | 'off' | 'blocked';
export function alertState(preference: AlertPreference, permission: AlertPermission): AlertState {
  if (preference !== 'on') return 'off';
  return permission === 'granted' ? 'on' : 'blocked';
}

let available: Promise<boolean> | null = null;
/** Whether this app can receive alerts: the Android app, built with Firebase configured. */
export function turnAlertsAvailable(): Promise<boolean> {
  available ??= (async () => {
    if (!bridge.native()) return false;
    try { return (await bridge.plugin.isAvailable()).available; } catch { return false; }
  })();
  return available;
}

async function permission(): Promise<AlertPermission> {
  try { return (await bridge.plugin.checkPermissions()).notifications; } catch { return 'denied'; }
}

let lastState: AlertState = 'off';
/** The state last read, for text that can't wait for the plugin. */
export const turnAlertsOn = () => lastState === 'on';

export async function turnAlertsState(): Promise<AlertState | 'unavailable'> {
  if (!await turnAlertsAvailable()) return 'unavailable';
  lastState = alertState(loadPreference(), await permission());
  return lastState;
}

export async function turnAlertsOffer(): Promise<boolean> {
  return await turnAlertsAvailable() && shouldOffer(loadPreference(), await permission());
}

const clients = (): SupabaseClient[] => [getSupabaseClient(), getRankedClient()];
/** `${user}|${token}` pairs registered by this page, so sign-in events don't repeat the request. */
const registered = new Set<string>();

async function registerWith(client: SupabaseClient, token: string) {
  const { data: { session } } = await client.auth.getSession();
  const key = session && `${session.user.id}|${token}`;
  if (!key || registered.has(key)) return;
  const { error } = await withRetry(() => client.rpc('ib_push_register', { p_token: token }));
  if (error) console.warn('Could not register for turn alerts', error.message);
  else registered.add(key);
}

async function unregisterWith(client: SupabaseClient, token: string) {
  const { data: { session } } = await client.auth.getSession();
  if (!session) return;
  const { error } = await client.rpc('ib_push_unregister', { p_token: token });
  if (error) console.warn('Could not withdraw turn alerts', error.message);
  registered.delete(`${session.user.id}|${token}`);
}

/** Refreshes this device's registration for every signed-in session. Never signs in by itself: a
 *  player who has never gone online has nobody to register. The server forgets devices unused
 *  for 60 days, so this runs on every start. */
export async function syncTurnAlerts(): Promise<void> {
  if (await turnAlertsState() !== 'on') return;
  let token: string;
  try { token = (await bridge.plugin.register()).token; } catch (error) { console.warn('Turn alerts unavailable', error); return; }
  const previous = storedToken();
  // Firebase replaced the token: the old one can no longer be reached, so withdraw it.
  if (previous && previous !== token) await Promise.all(clients().map(client => unregisterWith(client, previous).catch(() => {})));
  save(TOKEN_KEY, token);
  await Promise.all(clients().map(client => registerWith(client, token).catch(error => console.warn('Could not register for turn alerts', error))));
}

/** Asks Android for permission (a no-op before Android 13), then registers. `blocked`: the app's
 *  notifications are off in Android settings, and only openTurnAlertSettings() can help; alerts
 *  then start by themselves once the player allows them there and returns. */
export async function enableTurnAlerts(): Promise<AlertState> {
  if (await permission() === 'denied') {
    save(PREFERENCE_KEY, 'on');
    lastState = 'blocked';
    return 'blocked';
  }
  let answer: AlertPermission;
  try { answer = (await bridge.plugin.requestPermissions()).notifications; } catch { answer = 'denied'; }
  if (answer !== 'granted') {
    save(PREFERENCE_KEY, 'off');
    lastState = 'off';
    return 'off';
  }
  save(PREFERENCE_KEY, 'on');
  lastState = 'on';
  await syncTurnAlerts();
  return 'on';
}

/** Stops alerts on this device: the server forgets it for every session, and Firebase deletes the token. */
export async function disableTurnAlerts(): Promise<void> {
  save(PREFERENCE_KEY, 'off');
  lastState = 'off';
  const token = storedToken();
  if (token) await Promise.all(clients().map(client => unregisterWith(client, token).catch(() => {})));
  save(TOKEN_KEY, null);
  try { await bridge.plugin.unregister(); } catch { /* the server has already forgotten the device */ }
}

/** Remembers "Not now" from the offer, so it is never shown again. The options menu can still turn alerts on. */
export function declineTurnAlerts() { save(PREFERENCE_KEY, 'off'); }

export async function openTurnAlertSettings() {
  try { await bridge.plugin.openSettings(); } catch { /* nothing more to offer */ }
}

/** Before the ranked session signs out or deletes its profile: this device should stop hearing about its battles. */
export async function forgetRankedDevice(): Promise<void> {
  const token = storedToken();
  if (!token) return;
  // Signing out must not hang on a slow connection.
  await Promise.race([unregisterWith(getRankedClient(), token).catch(() => {}), new Promise(resolve => setTimeout(resolve, 5000))]);
}

/** Keeps registrations current and reports taps on alerts. Does nothing outside the Android app. */
export async function setupTurnAlerts(onOpened: (alert: OpenedAlert) => void): Promise<void> {
  if (!await turnAlertsAvailable()) return;
  await bridge.plugin.addListener('alertOpened', alert => {
    if (typeof alert?.match === 'string' && /^[a-z2-9]{6}$/.test(alert.match)) onOpened({ match: alert.match, ranked: alert.ranked === true });
  });
  // A new session (going online for the first time, or ranked sign-in) registers too. Supabase
  // asks that its callback not call Supabase directly, so the work runs a tick later.
  for (const client of clients()) {
    client.auth.onAuthStateChange(event => {
      if (event === 'SIGNED_IN') setTimeout(() => { void syncTurnAlerts(); }, 0);
    });
  }
  // Coming back from Android settings is when permission is most likely to have changed.
  document.addEventListener('visibilitychange', () => { if (!document.hidden) void syncTurnAlerts(); });
  await syncTurnAlerts();
}
