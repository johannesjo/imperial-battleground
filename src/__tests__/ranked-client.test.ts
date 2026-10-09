import { afterEach, expect, spyOn, test } from 'bun:test';
import { battleStateLabel, formatDelta, getRankedClient, nextRank, profileSummary, rankProgress, rankedBattleNote, RankedError, rankedRequest, rankTitle, resultLabel, timeAgo } from '../ranked';
import { commitDeployment, forgetFormation, storedFormation, submitTurn } from '../online-match';
import { verifyFormation } from '../online-core';
import { RULES_VERSION } from '../types';

const mocks: Array<{ mockRestore(): void }> = [];
afterEach(() => { for (const mock of mocks.splice(0)) mock.mockRestore(); });

function endpoint(result: unknown, status = 200) {
  mocks.push(spyOn(Object.getPrototypeOf(getRankedClient().functions), 'invoke').mockImplementation(async () => (status === 200
    ? { data: result, error: null }
    : { data: null, error: { context: new Response(JSON.stringify(result), { status }) } }) as never));
}
const turn = { seat: 1 as const, commands: [{ type: 'endTurn' as const }], fingerprint: '12345678' };

test('temporary referee failures preserve the completed turn for retry', async () => {
  endpoint({ error: 'Database temporarily unavailable' }, 503);
  expect(await submitTurn('abcdef', 0, turn, true)).toBe('retry');
  try { await rankedRequest('me'); throw new Error('Expected a failure'); }
  catch (error) {
    expect(error).toBeInstanceOf(RankedError);
    expect((error as RankedError).retryable).toBe(true);
  }
});

test('requests carry the rules version, and an outdated app stops instead of retrying', async () => {
  endpoint({ error: 'This version of Imperial Battleground is out of date.' }, 426);
  expect(await submitTurn('abcdef', 0, turn, true)).toBe('outdated');
  const invoke = mocks[0] as unknown as { mock: { calls: Array<[string, { body: Record<string, unknown> }]> } };
  expect(invoke.mock.calls[0]![1].body).toMatchObject({ action: 'turn', rules: RULES_VERSION, index: 0 });
  try { await rankedRequest('commit'); throw new Error('Expected a failure'); }
  catch (error) { expect(error).toMatchObject({ retryable: false, outdated: true }); }
});

test('illegal turns are rejected instead of retried forever', async () => {
  endpoint({ error: 'Illegal move' }, 400);
  expect(await submitTurn('abcdef', 0, turn, true)).toBe('rejected');
});

test('a timeout response without the proposed turn is not acknowledged as sent', async () => {
  endpoint({ match: { turn_count: 0, status: 'guest_won' } });
  expect(await submitTurn('abcdef', 0, turn, true)).toBe('rejected');
});

test('a persisted winning turn remains successful when retried after game over', async () => {
  endpoint({ match: { turn_count: 1, status: 'host_won' } });
  expect(await submitTurn('abcdef', 0, turn, true)).toBe('sent');
});

test('opposite ranked seats on one device keep independent sealed formations', async () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const storage = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  } });
  try {
    const client = getRankedClient();
    mocks.push(spyOn(client.auth, 'getSession').mockResolvedValue({ data: { session: { user: { id: 'player' } } }, error: null } as never));
    const query = { select: () => query, eq: () => query, maybeSingle: async () => ({ data: null, error: null }) };
    mocks.push(spyOn(client, 'from').mockReturnValue(query as never));
    const hashes: string[] = [];
    mocks.push(spyOn(Object.getPrototypeOf(client.functions), 'invoke').mockImplementation(async (_name: string, options: { body: unknown }) => {
      hashes.push((options!.body as { commitHash: string }).commitHash);
      return { data: {}, error: null } as never;
    }));
    const blue = [{ id: 'blue', col: 0 }], red = [{ id: 'red', col: 2 }];
    expect(await commitDeployment('abcdef', 1, blue, true)).toBe(true);
    expect(await commitDeployment('abcdef', 2, red, true)).toBe(true);
    for (const seat of [1, 2] as const) {
      const secret = storedFormation('abcdef', seat)!;
      expect(secret.formation).toEqual(seat === 1 ? blue : red);
      expect(await verifyFormation(secret.formation, secret.salt, hashes[seat - 1]!)).toBe(true);
    }
    forgetFormation('abcdef');
    expect(storedFormation('abcdef', 1)).toBeNull();
    expect(storedFormation('abcdef', 2)).toBeNull();
  } finally {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  }
});

test('rank titles follow rating bands; new commanders start as Sergeant', () => {
  expect([999, 1050, 1200, 1249, 1250, 1350, 1450, 1550, 1700, 1850, 2400].map(rankTitle))
    .toEqual(['Recruit', 'Corporal', 'Sergeant', 'Sergeant', 'Lieutenant', 'Captain', 'Major', 'Colonel', 'General', 'Marshal', 'Marshal']);
});

test('rank progress names the next title, and Marshals have none', () => {
  expect(nextRank(1200)).toEqual({ title: 'Lieutenant', needed: 50 });
  expect(nextRank(1000)).toEqual({ title: 'Corporal', needed: 50 });
  expect(nextRank(1849)).toEqual({ title: 'Marshal', needed: 1 });
  expect(nextRank(1850)).toBeNull();
});

test('rank progress fills through the current title', () => {
  expect(rankProgress(1150)).toBe(0);
  expect(rankProgress(1200)).toBe(0.5);
  expect(rankProgress(1000)).toBe(0.5);
  expect(rankProgress(1850)).toBe(1);
  expect(rankProgress(400)).toBe(0);
});

test('result times are relative for the first month', () => {
  const now = Date.parse('2026-10-07T12:00:00Z');
  expect(['2026-10-07T11:59:40Z', '2026-10-07T11:15:00Z', '2026-10-07T09:00:00Z', '2026-10-04T12:00:00Z'].map(iso => timeAgo(iso, now)))
    .toEqual(['just now', '45 min ago', '3 h ago', '3 d ago']);
  expect(timeAgo('not a date', now)).toBe('');
  expect(timeAgo('2026-01-02T12:00:00Z', now)).toContain('2026');
});

test('rating changes are signed for display', () => {
  expect([formatDelta(16), formatDelta(-12), formatDelta(0)]).toEqual(['+16', '\u221212', '0']);
});

test('battle and result labels speak from the player\'s side', () => {
  const battle = { id: 'abcdef', scenario: 0, status: 'active' };
  expect(battleStateLabel({ ...battle, state: 'your_turn', deploying: true })).toBe('Your move · deploy');
  expect(battleStateLabel({ ...battle, state: 'your_turn', deploying: true, sealed: true })).toBe('Your move · reveal formation');
  expect(battleStateLabel({ ...battle, state: 'expired' })).toBe('Idle limit reached · resolving');
  expect(battleStateLabel({ ...battle, status: 'open', state: 'invite' })).toBe('Waiting for an opponent to join');
  expect(battleStateLabel({ ...battle, status: 'open', state: 'invite', matchmaking: true })).toBe('Searching for an opponent');
  expect(battleStateLabel({ ...battle, state: 'their_turn' })).toBe('Opponent’s turn');
  expect(battleStateLabel({ ...battle, status: 'host_won' })).toBe('host won'); // older backend without states
  const result = { match_id: 'abcdef', scenario: 1, opponent: 'Rival', won: true, delta: 18, reason: 'resign' as const, finished_at: '' };
  expect(resultLabel(result)).toBe('Won by resignation vs Rival · +18');
  expect(resultLabel({ ...result, won: false, delta: -9, reason: 'timeout', opponent: null })).toBe('Lost on time vs a former commander · \u22129');
  expect(resultLabel({ ...result, won: false, delta: -9 })).toBe('Resigned vs Rival · \u22129');
  expect(resultLabel({ ...result, reason: 'battle' })).toBe('Victory vs Rival · +18');
  expect(profileSummary({ display_name: 'Me', rating: 1310, games: 12, wins: 8, losses: 4, rank: 3, peak_rating: 1342 }))
    .toBe('Lieutenant · 1310 Elo · #3 · 8W 4L · peak 1342');
});

test('ranked battle note shows the opponent and stakes, then the rated result', () => {
  expect(rankedBattleNote(null).tone).toBeNull();
  const opponent = { display_name: 'Rival', rating: 1400, games: 30, wins: 20, losses: 10 };
  const view = { seat: 1 as const, status: 'active', opponent, stakes: { win: 24, loss: -8 }, result: null };
  expect(rankedBattleNote(view).text).toBe('Ranked · Win +24 / Loss \u22128 · vs Rival (1400)');
  expect(rankedBattleNote({ ...view, stakes: { win: 0, loss: -31 } }).text).toBe('Ranked · Win 0 / Loss \u221231 · vs Rival (1400)');
  // The live status can be newer than the fetched view: never show stakes for a finished battle.
  expect(rankedBattleNote(view, 'guest_won')).toEqual({ tone: null, text: 'Ranked · Battle over · rating updating…' });
  expect(rankedBattleNote(view, 'guest_won', false).text).toBe('Ranked · Battle over · open Ranked for your rating');
  expect(rankedBattleNote(view, 'abandoned').text).toBe('Ranked · Abandoned · no rating change');
  expect(rankedBattleNote({ ...view, expired: true, stakes: null }).text).toBe('Ranked · Idle limit reached · resolving');
  const finished = { ...view, stakes: null, result: { won: true, reason: 'battle' as const, delta: 24, rating: 1224, rank: 7 } };
  expect(rankedBattleNote(finished)).toEqual({ tone: 'win', text: 'Victory · +24 Elo · now 1224 (Sergeant, #7)' });
  const resigned = { ...finished, result: { won: false, reason: 'resign' as const, delta: -8, rating: 1192, rank: null } };
  expect(rankedBattleNote(resigned)).toEqual({ tone: 'loss', text: 'Resigned · \u22128 Elo · now 1192 (Sergeant)' });
  expect(rankedBattleNote({ ...view, status: 'abandoned', stakes: null }).text).toBe('Ranked · Abandoned · no rating change');
});
