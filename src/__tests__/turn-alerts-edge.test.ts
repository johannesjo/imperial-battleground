// Exercise the ib-notify Edge Function with its Supabase, Google OAuth and FCM boundaries replaced.
import { afterAll, beforeAll, beforeEach, expect, test } from 'bun:test';
import { unlink } from 'node:fs/promises';
import { SCENARIOS } from '../types';

// The function's own module, loaded by path: it lives outside src/, which tsc compiles.
interface Alert { player: string; match: string; kind: string; ranked: boolean; scenario: number; opponent: string | null }
interface Messages {
  ALERT_KINDS: readonly string[]; SCENARIO_NAMES: string[];
  alertText(alert: Alert): { title: string; body: string }; parseAlert(body: unknown): Alert | null;
}
const messagesPath = '../../supabase/functions/ib-notify/messages.ts';
let messages: Messages;

let handle: (req: Request) => Promise<Response>;
const player = '11111111-1111-1111-1111-111111111111';
let devices: string[] = [];
const removed: string[][] = [];
let dbReads = 0;
const db = {
  from: () => ({
    select: () => ({ eq: async () => { dbReads++; return { data: devices.map(token => ({ token })), error: null }; } }),
    delete: () => ({ in: async (_column: string, tokens: string[]) => { removed.push(tokens); return { error: null }; } }),
  }),
};
let keys: CryptoKeyPair;
const env: Record<string, string> = { SUPABASE_URL: 'https://db.test', SUPABASE_SERVICE_ROLE_KEY: 'service', IB_NOTIFY_SECRET: 'test-secret' };
const tokenRequests: URLSearchParams[] = [];
const sent: Array<{ url: string; auth: string | null; message: Record<string, any> }> = [];
const globals = globalThis as typeof globalThis & { Deno?: unknown; __ibNotifyDb?: unknown };
const oldDeno = globals.Deno;
const originalFetch = globalThis.fetch;
const bundlePath = `/tmp/ib-notify-edge-test-${process.pid}.mjs`;

const decode = (part: string) => Uint8Array.from(atob(part.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
async function googleAndFcm(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  const url = String(input);
  if (url === 'https://oauth2.googleapis.com/token') {
    const form = new URLSearchParams(String(init?.body));
    tokenRequests.push(form);
    const [header, claims, signature] = form.get('assertion')!.split('.');
    const valid = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', keys.publicKey, decode(signature!), new TextEncoder().encode(`${header}.${claims}`));
    if (!valid) return Response.json({ error: 'invalid_grant' }, { status: 400 });
    return Response.json({ access_token: `access-${tokenRequests.length}`, expires_in: 3599 });
  }
  const message = JSON.parse(String(init?.body)).message;
  sent.push({ url, auth: new Headers(init?.headers).get('Authorization'), message });
  if (message.token === 'dead-device-token') {
    return Response.json({ error: { code: 404, status: 'NOT_FOUND', details: [{ '@type': 'type.googleapis.com/google.firebase.fcm.v1.FcmError', errorCode: 'UNREGISTERED' }] } }, { status: 404 });
  }
  if (message.token === 'busy-device-token') return Response.json({ error: { code: 503, status: 'UNAVAILABLE' } }, { status: 503 });
  // A wrong project or URL: not FCM's verdict on the token.
  if (message.token === 'misrouted-device-token') return new Response('<html>Not Found</html>', { status: 404, headers: { 'Content-Type': 'text/html' } });
  return Response.json({ name: 'projects/ib-test/messages/1' });
}

beforeAll(async () => {
  messages = await import(messagesPath) as Messages;
  keys = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
  const pkcs8 = btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.exportKey('pkcs8', keys.privateKey))));
  env.FCM_SERVICE_ACCOUNT = JSON.stringify({ project_id: 'ib-test', client_email: 'alerts@ib-test.iam.gserviceaccount.com',
    private_key: `-----BEGIN PRIVATE KEY-----\n${pkcs8.match(/.{1,64}/g)!.join('\n')}\n-----END PRIVATE KEY-----\n` });
  globals.__ibNotifyDb = db;
  globals.Deno = { env: { get: (key: string) => env[key] }, serve: (handler: typeof handle) => { handle = handler; } };
  const built = await Bun.build({ entrypoints: ['supabase/functions/ib-notify/index.ts'], target: 'bun', plugins: [{
    name: 'test-supabase', setup(build) {
      build.onResolve({ filter: /^npm:/ }, () => ({ path: 'supabase', namespace: 'test' }));
      build.onLoad({ filter: /.*/, namespace: 'test' }, () => ({ contents: 'export const createClient = () => globalThis.__ibNotifyDb;', loader: 'js' }));
    },
  }] });
  if (!built.success) throw new AggregateError(built.logs);
  await Bun.write(bundlePath, built.outputs[0]!);
  await import(bundlePath);
});
beforeEach(() => {
  devices = ['phone-device-token'];
  removed.length = 0; sent.length = 0; dbReads = 0;
  globalThis.fetch = googleAndFcm as typeof fetch;
});
afterAll(async () => {
  globals.Deno = oldDeno;
  delete globals.__ibNotifyDb;
  globalThis.fetch = originalFetch;
  await unlink(bundlePath);
});

const alert: Alert = { player, match: 'abcdef', kind: 'turn', ranked: true, scenario: 1, opponent: 'Old Guard (AI)' };
const notify = (body: unknown, secret = 'test-secret') => handle(new Request('https://test/ib-notify', {
  method: 'POST', headers: { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
}));

test('only the database triggers can ask for an alert', async () => {
  expect((await notify(alert, 'wrong-secret')).status).toBe(401);
  expect((await notify(alert, 'test-secret-but-longer')).status).toBe(401);
  expect((await handle(new Request('https://test/ib-notify', { method: 'POST', body: JSON.stringify(alert) }))).status).toBe(401);
  expect((await handle(new Request('https://test/ib-notify'))).status).toBe(405);
  expect((await notify({ ...alert, kind: 'victory' })).status).toBe(400);
  expect(dbReads).toBe(0);
  expect(sent).toHaveLength(0);
});

test('an alert reaches every device as a notification that opens its battle', async () => {
  devices = ['phone-device-token', 'tablet-device-token'];
  const res = await notify(alert);
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ sent: 2, gone: 0, failed: 0 });
  expect(sent.map(s => s.message.token)).toEqual(devices);
  expect(sent[0]!.url).toBe('https://fcm.googleapis.com/v1/projects/ib-test/messages:send');
  expect(sent[0]!.message).toEqual({
    token: 'phone-device-token',
    notification: { title: 'Your turn', body: 'Old Guard (AI) has moved · Battle Lines' },
    data: { ib_match: 'abcdef', ib_ranked: '1' },
    android: { priority: 'high', collapse_key: 'ib-abcdef', ttl: '1209600s', notification: { tag: 'ib-abcdef', channel_id: 'turns' } },
  });
  // One signed service-account assertion for both devices, and for the next alert too.
  expect(tokenRequests).toHaveLength(1);
  const claims = JSON.parse(new TextDecoder().decode(decode(tokenRequests[0]!.get('assertion')!.split('.')[1]!)));
  expect(claims).toMatchObject({ iss: 'alerts@ib-test.iam.gserviceaccount.com', scope: 'https://www.googleapis.com/auth/firebase.messaging', aud: 'https://oauth2.googleapis.com/token' });
  expect(claims.exp - claims.iat).toBe(3600);
  expect(sent.every(s => s.auth === 'Bearer access-1')).toBe(true);
  await notify({ ...alert, kind: 'start', ranked: false, opponent: null });
  expect(tokenRequests).toHaveLength(1);
  expect(sent[2]!.message.notification).toEqual({ title: 'Your turn', body: 'The battle has begun · Battle Lines' });
  expect(sent[2]!.message.data).toEqual({ ib_match: 'abcdef', ib_ranked: '0' });
});

test('uninstalled apps are forgotten; a busy FCM or a bare 404 keeps the device', async () => {
  devices = ['phone-device-token', 'dead-device-token', 'busy-device-token', 'misrouted-device-token'];
  const res = await notify(alert);
  expect(await res.json()).toEqual({ sent: 1, gone: 1, failed: 2 });
  expect(removed).toEqual([['dead-device-token']]);
});

test('a player without devices costs no Google request', async () => {
  devices = [];
  expect(await (await notify(alert)).json()).toEqual({ sent: 0, gone: 0, failed: 0 });
  expect(sent).toHaveLength(0);
});

test('alert texts lead with the action and name the map', () => {
  const { ALERT_KINDS, SCENARIO_NAMES, alertText } = messages;
  expect(SCENARIO_NAMES).toEqual(SCENARIOS.map(s => s.name));
  const casual = { ...alert, ranked: false, opponent: null, scenario: 0 };
  expect(ALERT_KINDS.map(kind => alertText({ ...casual, kind }))).toEqual([
    { title: 'Opponent joined', body: 'Border Clash · deploy your army' },
    { title: 'Your move: deploy', body: 'Your opponent has deployed · Border Clash' },
    { title: 'Your move: start the battle', body: 'Your opponent is ready · Border Clash' },
    { title: 'Your turn', body: 'The battle has begun · Border Clash' },
    { title: 'Your turn', body: 'Your opponent has moved · Border Clash' },
  ]);
  expect(alertText({ ...alert, kind: 'joined', scenario: 2 })).toEqual({ title: 'Opponent found', body: 'Old Guard (AI) · Grand Assault · deploy your army' });
  expect(alertText({ ...alert, scenario: 9 }).body).toBe('Old Guard (AI) has moved · Your battle');
});

test('alerts are checked field by field', () => {
  const { parseAlert } = messages;
  expect(parseAlert(alert)).toEqual(alert);
  expect(parseAlert({ ...alert, opponent: '  ' })).toEqual({ ...alert, opponent: null });
  expect(parseAlert({ ...alert, opponent: undefined })).toEqual({ ...alert, opponent: null });
  for (const broken of [null, 'turn', { ...alert, player: 'me' }, { ...alert, match: 'ABCDEF' }, { ...alert, kind: 'won' },
    { ...alert, ranked: 'yes' }, { ...alert, scenario: 1.5 }, { ...alert, opponent: 7 }]) {
    expect(parseAlert(broken)).toBeNull();
  }
});
