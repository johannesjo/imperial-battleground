import { expect, test } from 'bun:test';
import { emptyRankedView, loadRankedView, rankedViewDelay, rankedViewKey, rankedViewSettled } from '../ranked-view';
import type { RankedViewHost } from '../ranked-view';
import type { MatchRecord } from '../online-match';
import type { RankedBattleView } from '../ranked';
import { createInitialState } from '../game-state';

const baseMatch: MatchRecord = { id: 'abcdef', hostPlayer: 'host', guestPlayer: 'guest', scenario: 0, initialState: createInitialState(),
  status: 'active', turnCount: 0, ranked: true, matchmaking: false,
  players: { 1: { name: null, avatar: null }, 2: { name: null, avatar: null } } };
const view = (status: string, delta?: number): RankedBattleView => ({ seat: 1, status, opponent: null, stakes: { win: 16, loss: -16 },
  result: delta === undefined ? null : { won: delta > 0, reason: 'resign', delta, rating: 1200 + delta, rank: 1 } });

/** A host whose requests resolve in order from `replies` (an Error rejects) and whose timers run only on demand. */
function harness(replies: Array<RankedBattleView | Error>) {
  let match = { ...baseMatch };
  let active = true;
  const timers: Array<{ run: () => void; delayMs: number }> = [];
  let fetches = 0, changes = 0;
  const host: RankedViewHost = {
    match: () => match,
    active: () => active,
    fetch: async () => {
      fetches++;
      const reply = replies.shift();
      if (!reply) throw new Error('unexpected request');
      if (reply instanceof Error) throw reply;
      return reply;
    },
    changed: () => { changes++; },
    schedule: (run, delayMs) => { timers.push({ run, delayMs }); },
  };
  const state = emptyRankedView();
  const settle = () => new Promise(resolve => setTimeout(resolve, 0));
  return {
    state, host, timers, settle,
    get fetches() { return fetches; }, get changes() { return changes; },
    setMatch(patch: Partial<MatchRecord>) { match = { ...match, ...patch }; },
    leave() { active = false; },
    async fire() { const timer = timers.shift()!; timer.run(); await settle(); return timer.delayMs; },
  };
}

test('a loaded view is not fetched again until the status, guest or turn changes', async () => {
  const h = harness([view('active'), view('active'), view('active')]);
  await loadRankedView(h.state, h.host);
  expect(h.state.view?.status).toBe('active');
  expect(h.changes).toBe(1);
  expect(rankedViewSettled(h.state, h.host.match())).toBe(true);
  await loadRankedView(h.state, h.host);
  expect(h.fetches).toBe(1);
  h.setMatch({ turnCount: 1 });
  expect(rankedViewSettled(h.state, h.host.match())).toBe(false);
  await loadRankedView(h.state, h.host);
  expect(h.fetches).toBe(2);
  expect(h.state.key).toBe(rankedViewKey(h.host.match()));
  // A different guest at the same status and turn (a seat change) refreshes the opponent too.
  h.setMatch({ guestPlayer: 'other' });
  await loadRankedView(h.state, h.host);
  expect(h.fetches).toBe(3);
});

test('casual matches never request a ranked view', async () => {
  const h = harness([]);
  h.setMatch({ ranked: false });
  await loadRankedView(h.state, h.host);
  expect(h.fetches).toBe(0);
  expect(h.changes).toBe(0);
});

test('failures retry with backoff and give up after three attempts', async () => {
  const h = harness([new Error('offline'), new Error('offline'), new Error('offline')]);
  await loadRankedView(h.state, h.host);
  expect(h.state.key).toBeNull();
  expect(h.state.retrying).toBe(true);
  expect(await h.fire()).toBe(rankedViewDelay(1));
  expect(await h.fire()).toBe(rankedViewDelay(2));
  expect(h.fetches).toBe(3);
  expect(h.timers).toHaveLength(0);
  // Given up: settled for this key, so the dialog stops promising an update.
  expect(h.state.key).toBe(rankedViewKey(h.host.match()));
  expect(h.state.retrying).toBe(false);
  expect(h.changes).toBe(3);
});

test('a blip at the end of a battle still shows the rated result', async () => {
  const h = harness([new Error('503'), view('host_won', 18)]);
  h.setMatch({ status: 'host_won', turnCount: 12 });
  await loadRankedView(h.state, h.host);
  expect(h.state.view).toBeNull();
  await h.fire();
  expect(h.state.view?.result?.delta).toBe(18);
  expect(rankedViewSettled(h.state, h.host.match())).toBe(true);
});

test('snapshots during a pending retry wait for it instead of skipping the backoff', async () => {
  const h = harness([new Error('offline'), view('host_won', 18)]);
  await loadRankedView(h.state, h.host);
  h.setMatch({ status: 'host_won', turnCount: 3 });
  await loadRankedView(h.state, h.host);
  expect(h.fetches).toBe(1);
  // The retry fetches for the match as it is now, with a fresh failure count for the new key.
  await h.fire();
  expect(h.fetches).toBe(2);
  expect(h.state.key).toBe(rankedViewKey(h.host.match()));
  expect(h.state.failures).toBe(0);
  expect(h.state.view?.result?.delta).toBe(18);
});

test('a change while a request is in flight is fetched right after it', async () => {
  const h = harness([view('active'), view('guest_won', -18)]);
  const first = loadRankedView(h.state, h.host);
  h.setMatch({ status: 'guest_won', turnCount: 5 });
  // Concurrent calls are dropped while one request is loading.
  await loadRankedView(h.state, h.host);
  await first;
  await h.settle();
  expect(h.fetches).toBe(2);
  expect(h.state.view?.result?.delta).toBe(-18);
  expect(rankedViewSettled(h.state, h.host.match())).toBe(true);
});

test('leaving the battle stops storing results and scheduling retries', async () => {
  const ok = harness([view('active')]);
  const pending = loadRankedView(ok.state, ok.host);
  ok.leave();
  await pending;
  expect(ok.state.view).toBeNull();
  expect(ok.changes).toBe(0);

  const failing = harness([new Error('offline')]);
  const request = loadRankedView(failing.state, failing.host);
  failing.leave();
  await request;
  expect(failing.timers).toHaveLength(0);

  const retrying = harness([new Error('offline')]);
  await loadRankedView(retrying.state, retrying.host);
  retrying.leave();
  await retrying.fire();
  expect(retrying.fetches).toBe(1);
});
