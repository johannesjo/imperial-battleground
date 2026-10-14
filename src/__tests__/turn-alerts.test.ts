import { afterAll, afterEach, beforeAll, beforeEach, expect, spyOn, test } from 'bun:test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { getSupabaseClient } from '../online';
import { getRankedClient } from '../ranked';
import { alertState, bridge, disableTurnAlerts, enableTurnAlerts, forgetRankedDevice, loadPreference, shouldOffer, showingBattle, syncTurnAlerts, turnAlertsOffer, turnAlertsOn, turnAlertsState, type AlertPermission } from '../turn-alerts';

const store = new Map<string, string>();
const previousStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
const native = { permission: 'prompt' as AlertPermission, answer: 'granted' as AlertPermission, token: 'device-token-1', unregistered: 0, requests: 0, open: [] as Array<string | null> };
const restoreBridge = { ...bridge };
beforeAll(() => {
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => void store.set(key, value),
    removeItem: (key: string) => void store.delete(key),
  } });
  bridge.native = () => true;
  bridge.plugin = {
    isAvailable: async () => ({ available: true }),
    checkPermissions: async () => ({ notifications: native.permission }),
    requestPermissions: async () => { native.requests++; native.permission = native.answer; return { notifications: native.answer }; },
    register: async () => ({ token: native.token }),
    unregister: async () => { native.unregistered++; },
    openSettings: async () => {},
    setOpenBattle: async ({ match }) => { native.open.push(match); },
    addListener: async () => ({ remove: async () => {} }),
  };
});
afterAll(() => {
  Object.assign(bridge, restoreBridge);
  if (previousStorage) Object.defineProperty(globalThis, 'localStorage', previousStorage);
  else delete (globalThis as { localStorage?: unknown }).localStorage;
});

// Each client's RPCs as "casual:name:token" / "ranked:name:token"; a client without a session sends none.
let rpcs: string[] = [];
const mocks: Array<{ mockRestore(): void }> = [];
function session(client: SupabaseClient, label: string, user: string | null) {
  mocks.push(spyOn(client.auth, 'getSession').mockImplementation(async () => ({ data: { session: user ? { user: { id: user } } : null }, error: null }) as never));
  mocks.push(spyOn(client, 'rpc').mockImplementation(((name: string, args: { p_token: string }) => {
    rpcs.push(`${label}:${name.replace('ib_push_', '')}:${args.p_token}`);
    return Promise.resolve({ data: null, error: null });
  }) as never));
}
let users = 0;
beforeEach(() => {
  store.clear(); rpcs = [];
  Object.assign(native, { permission: 'prompt', answer: 'granted', token: 'device-token-1', unregistered: 0, requests: 0, open: [] });
  // Fresh users each test: registrations are remembered per user and token for the page's life.
  users++;
  session(getSupabaseClient(), 'casual', `casual-${users}`);
  session(getRankedClient(), 'ranked', `ranked-${users}`);
});
afterEach(() => { for (const mock of mocks.splice(0)) mock.mockRestore(); });

test('the offer shows once, to players who have not answered or blocked notifications', () => {
  expect(shouldOffer(null, 'prompt')).toBe(true);
  expect(shouldOffer(null, 'granted')).toBe(true);
  expect(shouldOffer(null, 'denied')).toBe(false);
  expect(shouldOffer('off', 'prompt')).toBe(false);
  expect(shouldOffer('on', 'granted')).toBe(false);
  expect([alertState(null, 'granted'), alertState('off', 'granted'), alertState('on', 'granted'), alertState('on', 'denied')]).toEqual(['off', 'off', 'on', 'blocked']);
  expect(loadPreference({ getItem: () => 'on' })).toBe('on');
  expect(loadPreference({ getItem: () => 'maybe' })).toBeNull();
  expect(loadPreference({ getItem: () => { throw new Error('blocked storage'); } })).toBeNull();
});

test('turning alerts on asks Android, then registers the device for both sessions', async () => {
  expect(await turnAlertsOffer()).toBe(true);
  expect(await enableTurnAlerts()).toBe('on');
  expect(native.requests).toBe(1);
  expect(rpcs.sort()).toEqual(['casual:register:device-token-1', 'ranked:register:device-token-1']);
  expect([await turnAlertsState(), turnAlertsOn(), await turnAlertsOffer()]).toEqual(['on', true, false]);
  // Later starts refresh nothing new within the same page.
  rpcs = [];
  await syncTurnAlerts();
  expect(rpcs).toEqual([]);
});

test('a player signed in to casual play only registers that session', async () => {
  for (const mock of mocks.splice(0)) mock.mockRestore();
  session(getSupabaseClient(), 'casual', `casual-only-${users}`);
  session(getRankedClient(), 'ranked', null);
  await enableTurnAlerts();
  expect(rpcs).toEqual(['casual:register:device-token-1']);
});

test('declining the Android prompt leaves alerts off and asks no more', async () => {
  native.answer = 'denied';
  expect(await enableTurnAlerts()).toBe('off');
  expect(rpcs).toEqual([]);
  expect(await turnAlertsOffer()).toBe(false);
  expect(await turnAlertsState()).toBe('off');
});

test('notifications blocked in Android settings: alerts start once they are allowed there', async () => {
  native.permission = 'denied';
  expect(await turnAlertsOffer()).toBe(false);
  expect(await enableTurnAlerts()).toBe('blocked');
  expect(native.requests).toBe(0);
  expect(await turnAlertsState()).toBe('blocked');
  await syncTurnAlerts();
  expect(rpcs).toEqual([]);
  native.permission = 'granted'; // back from Android settings
  await syncTurnAlerts();
  expect(rpcs.sort()).toEqual(['casual:register:device-token-1', 'ranked:register:device-token-1']);
});

test('a replaced Firebase token is withdrawn and the new one registered', async () => {
  await enableTurnAlerts();
  rpcs = [];
  native.token = 'device-token-2';
  await syncTurnAlerts();
  expect(rpcs.sort()).toEqual(['casual:register:device-token-2', 'casual:unregister:device-token-1', 'ranked:register:device-token-2', 'ranked:unregister:device-token-1']);
});

test('turning alerts off withdraws the device everywhere and deletes its token', async () => {
  await enableTurnAlerts();
  rpcs = [];
  await disableTurnAlerts();
  expect(rpcs.sort()).toEqual(['casual:unregister:device-token-1', 'ranked:unregister:device-token-1']);
  expect(native.unregistered).toBe(1);
  expect(await turnAlertsState()).toBe('off');
  rpcs = [];
  await syncTurnAlerts();
  expect(rpcs).toEqual([]);
});

test('signing out of ranked withdraws only the ranked session', async () => {
  await enableTurnAlerts();
  rpcs = [];
  await forgetRankedDevice();
  expect(rpcs).toEqual(['ranked:unregister:device-token-1']);
});

test('syncs overlapping a sync run once more, not once each', async () => {
  await enableTurnAlerts();
  for (const mock of mocks.splice(0)) mock.mockRestore();
  session(getSupabaseClient(), 'casual', `casual-again-${users}`);
  session(getRankedClient(), 'ranked', `ranked-again-${users}`);
  rpcs = [];
  await Promise.all([syncTurnAlerts(), syncTurnAlerts(), syncTurnAlerts()]);
  expect(rpcs.sort()).toEqual(['casual:register:device-token-1', 'ranked:register:device-token-1']);
});

test('the battle on screen is passed to Android, which keeps its alerts quiet', async () => {
  showingBattle('abcdef');
  showingBattle(null);
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(native.open).toEqual(['abcdef', null]);
});

test('with storage blocked, the choice still holds while the page is open', async () => {
  const working = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')!;
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, get() { throw new Error('storage blocked'); } });
  try {
    expect(await enableTurnAlerts()).toBe('on');
    expect(await turnAlertsState()).toBe('on');
    expect(rpcs.sort()).toEqual(['casual:register:device-token-1', 'ranked:register:device-token-1']);
  } finally { Object.defineProperty(globalThis, 'localStorage', working); }
});
