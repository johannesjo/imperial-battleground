// Turn alerts: the turn-alert triggers (migration 0013) call this through pg_net whenever an online
// battle starts waiting on a player. It sends the alert to each of that player's devices through
// Firebase Cloud Messaging (HTTP v1) and forgets devices that Firebase reports as gone.
// Players never call it: requests must carry IB_NOTIFY_SECRET, the secret the triggers read from
// the Vault. See docs/turn-alerts.md.
import { createClient } from 'npm:@supabase/supabase-js@2.117.2';
import { fcmMessage, parseAlert, type Alert } from './messages.ts';

const required = (key: string) => {
  const value = Deno.env.get(key);
  if (!value) throw new Error(`Missing server configuration: ${key}`);
  return value;
};
const db = createClient(required('SUPABASE_URL'), required('SUPABASE_SERVICE_ROLE_KEY'), {
  auth: { persistSession: false, autoRefreshToken: false },
});
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

/** Compares without exiting early, so response timing doesn't reveal how much of a guess was right. */
function sameSecret(given: string, expected: string): boolean {
  const a = new TextEncoder().encode(given), b = new TextEncoder().encode(expected);
  let diff = a.length ^ b.length;
  for (let i = 0; i < b.length; i++) diff |= (a[i] ?? 0) ^ b[i]!;
  return diff === 0;
}

// --- Google OAuth for FCM: a service-account JWT exchanged for an hour-long access token ---------

interface ServiceAccount { client_email: string; private_key: string; project_id: string }
function serviceAccount(): ServiceAccount {
  const account = JSON.parse(required('FCM_SERVICE_ACCOUNT'));
  if (typeof account?.client_email !== 'string' || typeof account.private_key !== 'string' || typeof account.project_id !== 'string') {
    throw new Error('FCM_SERVICE_ACCOUNT must be the Firebase service account key file (JSON)');
  }
  return account;
}
const base64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const encodeJson = (value: unknown) => base64url(new TextEncoder().encode(JSON.stringify(value)));

// The request itself is cached, so a player's devices share one exchange. Google issues these
// tokens for an hour; renew five minutes early.
let cachedToken: { value: Promise<string>; expires: number } | null = null;
function accessToken(account: ServiceAccount): Promise<string> {
  if (cachedToken && cachedToken.expires > Date.now()) return cachedToken.value;
  const value = requestAccessToken(account);
  const entry = cachedToken = { value, expires: Date.now() + 55 * 60_000 };
  value.catch(() => { if (cachedToken === entry) cachedToken = null; });
  return value;
}
async function requestAccessToken(account: ServiceAccount): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const unsigned = `${encodeJson({ alg: 'RS256', typ: 'JWT' })}.${encodeJson({
    iss: account.client_email, scope: 'https://www.googleapis.com/auth/firebase.messaging',
    aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600,
  })}`;
  const der = Uint8Array.from(atob(account.private_key.replace(/-----[A-Z ]+-----|\s/g, '')), c => c.charCodeAt(0));
  const key = await crypto.subtle.importKey('pkcs8', der, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  const signature = new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(unsigned)));
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${unsigned}.${base64url(signature)}` }),
    signal: AbortSignal.timeout(10_000),
  });
  const json = await res.json().catch(() => null);
  if (!res.ok || typeof json?.access_token !== 'string') throw new Error(`Google token exchange failed (${res.status})`);
  return json.access_token;
}

// --- Sending ----------------------------------------------------------------------------------

type Outcome = 'sent' | 'gone' | 'failed';
/** UNREGISTERED: the app was uninstalled or the token replaced. SENDER_ID_MISMATCH: the token
 *  belongs to another Firebase project. Neither will ever work again. */
const GONE = new Set(['UNREGISTERED', 'SENDER_ID_MISMATCH']);

async function sendOne(account: ServiceAccount, alert: Alert, token: string, retried = false): Promise<Outcome> {
  const res = await fetch(`https://fcm.googleapis.com/v1/projects/${encodeURIComponent(account.project_id)}/messages:send`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${await accessToken(account)}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ message: fcmMessage(alert, token) }),
    signal: AbortSignal.timeout(10_000),
  });
  if (res.ok) return 'sent';
  // An access token revoked before its expiry: fetch a fresh one once.
  if (res.status === 401 && !retried) { cachedToken = null; return sendOne(account, alert, token, true); }
  const error = (await res.json().catch(() => null))?.error;
  // Only FCM's own verdict on the token: a 404 from a wrong project or URL must not wipe every device.
  const code = error?.details?.find((d: { errorCode?: string }) => d?.errorCode)?.errorCode;
  if (GONE.has(code)) return 'gone';
  console.error('FCM send failed', res.status, code ?? error?.status ?? '', error?.message ?? '');
  return 'failed';
}

Deno.serve(async req => {
  if (req.method !== 'POST') return reply({ error: 'Use POST' }, 405);
  const bearer = req.headers.get('Authorization')?.match(/^Bearer (.+)$/i)?.[1] ?? '';
  let secret: string;
  try { secret = required('IB_NOTIFY_SECRET'); } catch (error) { console.error(String(error)); return reply({ error: 'Not configured' }, 503); }
  if (!sameSecret(bearer, secret)) return reply({ error: 'Unauthorized' }, 401);
  const alert = parseAlert(await req.json().catch(() => null));
  if (!alert) return reply({ error: 'Invalid alert' }, 400);
  try {
    const { data: devices, error } = await db.from('ib_push_devices').select('token').eq('player', alert.player);
    if (error) throw new Error(`Device lookup failed: ${error.message}`);
    const tokens: string[] = (devices ?? []).map((d: { token: string }) => d.token);
    if (!tokens.length) return reply({ sent: 0, gone: 0, failed: 0 });
    const account = serviceAccount();
    const outcomes = await Promise.all(tokens.map(token => sendOne(account, alert, token).catch(error => {
      console.error('FCM send failed', String(error));
      return 'failed' as const;
    })));
    const gone = tokens.filter((_, i) => outcomes[i] === 'gone');
    // A dead token is dead for every player who registered it on that device.
    if (gone.length) {
      const { error: removal } = await db.from('ib_push_devices').delete().in('token', gone);
      if (removal) console.error('Could not forget devices', removal.message);
      else console.log(`Forgot ${gone.length} device(s) that FCM reports as gone`);
    }
    const count = (outcome: Outcome) => outcomes.filter(o => o === outcome).length;
    return reply({ sent: count('sent'), gone: count('gone'), failed: count('failed') });
  } catch (error) {
    console.error('Turn alert failed', String(error));
    return reply({ error: 'Turn alert failed' }, 500);
  }
});
