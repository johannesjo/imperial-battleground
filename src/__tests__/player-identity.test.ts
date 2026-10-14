import { describe, expect, test } from 'bun:test';
import { cleanName, onlineIdentity, rememberRankedIdentity, savePlayerName, seatIdentity, validAvatar } from '../player-identity';
import { casualBattleNote, myBattle } from '../online-battles';

function memory() {
  const items = new Map<string, string>();
  return { getItem: (k: string) => items.get(k) ?? null, setItem: (k: string, v: string) => { items.set(k, v); }, removeItem: (k: string) => { items.delete(k); } };
}
const picture = 'https://lh3.googleusercontent.com/a/abc123=s96-c';

describe('player identity', () => {
  test('names are trimmed, single-spaced, free of control characters and at most 40 characters', () => {
    expect(cleanName('  Ada \n  Lovelace\u0007 ')).toBe('Ada Lovelace');
    expect(cleanName('   ')).toBeNull();
    expect(cleanName(42)).toBeNull();
    expect([...cleanName('🎖'.repeat(50))!].length).toBe(40);
    expect(cleanName(`${'a'.repeat(39)} b`)).toBe('a'.repeat(39));
    expect(cleanName('\u202eAda\u2066')).toBe('Ada');
  });

  test('only Google-hosted pictures are accepted', () => {
    expect(validAvatar(picture)).toBe(true);
    expect(validAvatar('https://lh5.ggpht.com/x')).toBe(true);
    expect(validAvatar('http://lh3.googleusercontent.com/a')).toBe(false);
    expect(validAvatar('https://lh3.googleusercontent.com.evil.example/a')).toBe(false);
    // Other googleusercontent hosts can serve anyone's content (e.g. Compute Engine machines).
    expect(validAvatar('https://1.2.3.4.bc.googleusercontent.com/t.png')).toBe(false);
    expect(validAvatar('https://evil.example/googleusercontent.com/a')).toBe(false);
    expect(validAvatar('javascript:alert(1)')).toBe(false);
    expect(seatIdentity(' Bo ', 'https://evil.example/a.png')).toEqual({ name: 'Bo', avatar: null });
  });

  test('a typed name wins over the Play Games one; the picture comes from Play Games', () => {
    const store = memory();
    expect(onlineIdentity(store)).toEqual({ name: null, avatar: null });
    rememberRankedIdentity({ display_name: 'PlayGamesAda', avatar_url: picture }, store);
    expect(onlineIdentity(store)).toEqual({ name: 'PlayGamesAda', avatar: picture });
    savePlayerName('  Ada ', store);
    expect(onlineIdentity(store)).toEqual({ name: 'Ada', avatar: picture });
    rememberRankedIdentity(null, store);
    expect(onlineIdentity(store)).toEqual({ name: 'Ada', avatar: null });
    savePlayerName('', store);
    expect(onlineIdentity(store)).toEqual({ name: null, avatar: null });
  });

  test('the battle list and note name the other seat', () => {
    const row = { id: 'abc234', host_player: 'host', guest_player: 'guest', scenario: 0, status: 'active', turn_count: 0,
      last_move_at: '2026-10-01T10:00:00Z', host_name: 'Ada', host_avatar: picture, guest_name: 'Bo', guest_avatar: null };
    expect(myBattle(row, [], 'guest')!.opponent).toEqual({ name: 'Ada', avatar: picture });
    expect(myBattle(row, [], 'host')!.opponent).toEqual({ name: 'Bo', avatar: null });
    // A database without names (before migration 0011) lists battles as before.
    expect(myBattle({ ...row, host_name: undefined, host_avatar: undefined }, [], 'guest')!.opponent).toEqual({ name: null, avatar: null });
    expect(casualBattleNote({ name: 'Ada', avatar: null })).toBe('Multiplayer · vs Ada');
    expect(casualBattleNote({ name: null, avatar: picture })).toBeNull();
  });
});
