import { expect, test } from 'bun:test';
import { beginDailyRecord, dailyCounts, dailyKey, dailyResult, flushDailyRecord, parseDailyBoard, settleWithin, updateDailyRecord } from '../daily';

test('the daily key is the UTC date, whatever the local time zone', () => {
  expect(dailyKey(new Date('2026-10-08T23:59:59.999Z'))).toBe('2026-10-08');
  expect(dailyKey(new Date('2026-10-09T00:00:00Z'))).toBe('2026-10-09');
  expect(dailyKey(new Date('2026-10-09T01:30:00+02:00'))).toBe('2026-10-08');
});

test('reported results stay inside the server checks', () => {
  expect(dailyResult(6, 3)).toEqual({ waves: 6, lost: 3, retries: 0 });
  expect(dailyResult(12, -1, 2)).toEqual({ waves: 10, lost: 0, retries: 2 });
  expect(dailyResult(Number.NaN, 900.7, 5000)).toEqual({ waves: 0, lost: 500, retries: 1000 });
});

test('board rows are parsed, and malformed ones dropped', () => {
  expect(parseDailyBoard(null)).toBeNull();
  expect(parseDailyBoard([
    { place: '1', name: 'Captain Iron Hawk', commander: 'levy', waves: 6, lost: 1, mine: false },
    { place: 2, name: 'Major Grey Wolf', commander: 'guard', waves: 6, lost: 3, retries: 2, mine: true },
    { place: 3, name: 'Sergeant Red Fox', commander: 'levy', waves: 2, lost: 4, retries: 'x', mine: null },
    null, { name: 'No place' },
  ])).toEqual([
    // Boards from before retries were counted carry none.
    { place: 1, name: 'Captain Iron Hawk', commander: 'levy', waves: 6, lost: 1, retries: 0, mine: false },
    { place: 2, name: 'Major Grey Wolf', commander: 'guard', waves: 6, lost: 3, retries: 2, mine: true },
    { place: 3, name: 'Sergeant Red Fox', commander: 'levy', waves: 2, lost: 4, retries: 0, mine: false },
  ]);
});

test('a hung or failed request settles to the fallback', async () => {
  expect(await settleWithin(Promise.resolve('ok'), 50, 'late')).toBe('ok');
  expect(await settleWithin(new Promise<string>(() => {}), 10, 'late')).toBe('late');
  expect(await settleWithin(Promise.reject(new Error('offline')), 50, null)).toBeNull();
});

test('the day board run is recorded on the device from its start, and stale records are dropped', async () => {
  const store = new Map<string, string>();
  const previous = globalThis.localStorage;
  globalThis.localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k) } as unknown as Storage;
  try {
    expect(dailyCounts('2026-10-08')).toBe(true);
    beginDailyRecord('2026-10-08', 'levy');
    expect(dailyCounts('2026-10-08')).toBe(false); // Reloading mid-run grants no fresh attempt.
    expect(dailyCounts('2026-10-09')).toBe(true);
    updateDailyRecord('2026-10-08', 4, 2, 1);
    updateDailyRecord('2026-10-07', 9, 0); // Another day's progress never overwrites it.
    expect(JSON.parse(store.get('ib-daily-record')!)).toEqual({ day: '2026-10-08', commander: 'levy', waves: 4, lost: 2, retries: 1 });
    // Too old for the server's window: dropped without a request.
    expect(await flushDailyRecord('2026-10-10')).toBe('expired');
    expect(store.has('ib-daily-record')).toBe(false);
    expect(dailyCounts('2026-10-08')).toBe(true);
    // A resumed historical run checks the real date when the caller omits today.
    beginDailyRecord('2000-01-01', 'guard');
    expect(await flushDailyRecord()).toBe('expired');
    expect(store.has('ib-daily-record')).toBe(false);
    expect(await flushDailyRecord()).toBeNull();
  } finally {
    globalThis.localStorage = previous;
  }
});
