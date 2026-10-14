import { describe, expect, test } from 'bun:test';
import { battlesBadge, myBattle, myBattleLabel, sortMyBattles, type DeploymentListRow, type MatchListRow } from '../online-battles';

const row = (over: Partial<MatchListRow> = {}): MatchListRow => ({ id: 'abc234', host_player: 'host', guest_player: 'guest', scenario: 0,
  status: 'active', turn_count: 0, last_move_at: '2026-10-01T10:00:00Z', ...over });
const dep = (seat: 1 | 2, revealed: boolean, match_id = 'abc234'): DeploymentListRow => ({ match_id, seat, revealed_at: revealed ? '2026-10-01T10:00:00Z' : null });

describe('my battles', () => {
  test('an unjoined invite waits for a friend', () => {
    const battle = myBattle(row({ status: 'open', guest_player: null }), [], 'host')!;
    expect(battle.state).toBe('invite');
    expect(myBattleLabel(battle)).toBe('Waiting for a friend to join');
  });

  test('a host may seal before the friend joins; the invite still waits on them', () => {
    const battle = myBattle(row({ status: 'open', guest_player: null }), [dep(1, false)], 'host')!;
    expect(battle).toMatchObject({ state: 'invite', sealed: true });
    expect(myBattleLabel(battle)).toBe('Waiting for a friend to join');
  });

  test('battles that are over or not ours are left out', () => {
    expect(myBattle(row({ status: 'host_won' }), [], 'host')).toBeNull();
    expect(myBattle(row({ status: 'abandoned' }), [], 'guest')).toBeNull();
    expect(myBattle(row(), [], 'stranger')).toBeNull();
  });

  test('deployment waits on whoever has not sealed or revealed', () => {
    expect(myBattleLabel(myBattle(row(), [], 'guest')!)).toBe('Your move · deploy');
    expect(myBattleLabel(myBattle(row(), [dep(2, false)], 'guest')!)).toBe('Opponent deploying');
    expect(myBattleLabel(myBattle(row(), [dep(1, false), dep(2, false)], 'guest')!)).toBe('Your move · start battle');
    expect(myBattleLabel(myBattle(row(), [dep(1, false), dep(2, true)], 'guest')!)).toBe('Opponent deploying');
    // Another battle's deployments never count.
    expect(myBattleLabel(myBattle(row(), [dep(2, true, 'zzz234')], 'guest')!)).toBe('Your move · deploy');
  });

  test('in battle, Blue moves on even turns', () => {
    const both = [dep(1, true), dep(2, true)];
    expect(myBattleLabel(myBattle(row({ turn_count: 0 }), both, 'host')!)).toBe('Your turn');
    expect(myBattleLabel(myBattle(row({ turn_count: 0 }), both, 'guest')!)).toBe('Opponent’s turn');
    expect(myBattle(row({ turn_count: 3 }), both, 'guest')!.state).toBe('your_turn');
  });

  test('battles waiting on us come first, then the most recent', () => {
    const both = (id: string) => [dep(1, true, id), dep(2, true, id)];
    const old = myBattle(row({ id: 'old234', turn_count: 1, last_move_at: '2026-09-01T00:00:00Z' }), both('old234'), 'host')!;
    const recent = myBattle(row({ id: 'new234', turn_count: 1, last_move_at: '2026-10-01T00:00:00Z' }), both('new234'), 'host')!;
    const mine = myBattle(row({ id: 'own234', turn_count: 2, last_move_at: '2026-08-01T00:00:00Z' }), both('own234'), 'host')!;
    expect(sortMyBattles([old, recent, mine]).map(b => b.id)).toEqual(['own234', 'new234', 'old234']);
  });
});

describe('menu badge', () => {
  test('gold while any battle awaits the player', () => {
    expect(battlesBadge(['their_turn', 'your_turn'])).toEqual({ text: 'Your turn!', yourTurn: true });
    expect(battlesBadge(['your_turn', 'invite', 'your_turn'])).toEqual({ text: 'Your turn! (2)', yourTurn: true });
  });

  test('muted while only others hold the move', () => {
    expect(battlesBadge(['invite', 'their_turn'])).toEqual({ text: 'Opponent’s turn', yourTurn: false });
    expect(battlesBadge(['invite'])).toEqual({ text: 'Invite open', yourTurn: false });
    expect(battlesBadge(['invite'], 'Searching…')).toEqual({ text: 'Searching…', yourTurn: false });
  });

  test('hidden with nothing in progress', () => {
    expect(battlesBadge([])).toBeNull();
    expect(battlesBadge(['won', 'expired'])).toBeNull();
  });
});
