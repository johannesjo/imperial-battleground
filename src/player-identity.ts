// src/player-identity.ts
// The name, and picture when there is one, an online opponent sees. Players stay anonymous unless they
// give a name or have signed in to Ranked, whose Play Games name and picture are then reused.
// Storage may be unavailable (private mode), so nothing here throws.

export interface PlayerIdentity { name: string | null; avatar: string | null }

export const MAX_NAME_LENGTH = 40;
const NAME_KEY = 'ib-player-name';
const RANKED_KEY = 'ib-ranked-identity';

/** Mirrors ib_valid_avatar (migration 0012): only Google-hosted profile pictures are ever loaded. */
const AVATAR = /^https:\/\/lh[0-9]+\.(googleusercontent|ggpht)\.com\/[^\s"'<>\\]+$/;
export function validAvatar(url: unknown): url is string {
  return typeof url === 'string' && url.length <= 600 && AVATAR.test(url);
}

/** Trimmed, single-spaced, without control or text-direction characters (which would reverse a name on the board) and at most 40 characters; null when nothing is left. */
export function cleanName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const name = [...raw.replace(/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, ' ').replace(/\s+/g, ' ').trim()].slice(0, MAX_NAME_LENGTH).join('').trim();
  return name || null;
}

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
const storage = (store?: Store): Store | undefined => { try { return store ?? globalThis.localStorage; } catch { return undefined; } };
function read(key: string, store?: Store): string | null {
  try { return storage(store)?.getItem(key) ?? null; } catch { return null; }
}
function write(key: string, value: string | null, store?: Store): void {
  try { if (value === null) storage(store)?.removeItem(key); else storage(store)?.setItem(key, value); } catch { /* kept for this session only */ }
}

/** The name typed for online battles, if any. */
export function loadPlayerName(store?: Store): string | null {
  return cleanName(read(NAME_KEY, store));
}
export function savePlayerName(raw: string, store?: Store): string | null {
  const name = cleanName(raw);
  write(NAME_KEY, name, store);
  return name;
}

/** The ranked profile's name and picture, remembered on sign-in and forgotten on sign-out. */
export function rememberRankedIdentity(profile: { display_name: string; avatar_url?: string | null } | null, store?: Store): void {
  write(RANKED_KEY, profile ? JSON.stringify({ name: cleanName(profile.display_name), avatar: validAvatar(profile.avatar_url) ? profile.avatar_url : null }) : null, store);
}
export function rankedIdentity(store?: Store): PlayerIdentity {
  try {
    const saved = JSON.parse(read(RANKED_KEY, store) ?? 'null') as Partial<PlayerIdentity> | null;
    return { name: cleanName(saved?.name), avatar: validAvatar(saved?.avatar) ? saved.avatar : null };
  } catch { return { name: null, avatar: null }; }
}

/** What this player shows their casual opponents: a typed name wins over the Play Games one. */
export function onlineIdentity(store?: Store): PlayerIdentity {
  const ranked = rankedIdentity(store);
  return { name: loadPlayerName(store) ?? ranked.name, avatar: ranked.avatar };
}

/** One seat's identity as stored on a match row, sanitised: the row is written by the other player. */
export function seatIdentity(name: unknown, avatar: unknown): PlayerIdentity {
  return { name: cleanName(name), avatar: validAvatar(avatar) ? avatar : null };
}
