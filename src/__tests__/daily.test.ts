import { expect, test } from 'bun:test';
import { dailyKey, dailyResult, parseDailyBoard, settleWithin } from '../daily';

test('the daily key is the UTC date, whatever the local time zone', () => {
  expect(dailyKey(new Date('2026-10-08T23:59:59.999Z'))).toBe('2026-10-08');
  expect(dailyKey(new Date('2026-10-09T00:00:00Z'))).toBe('2026-10-09');
  expect(dailyKey(new Date('2026-10-09T01:30:00+02:00'))).toBe('2026-10-08');
});

test('reported results stay inside the server checks', () => {
  expect(dailyResult(6, 3)).toEqual({ waves: 6, lost: 3 });
  expect(dailyResult(12, -1)).toEqual({ waves: 10, lost: 0 });
  expect(dailyResult(Number.NaN, 900.7)).toEqual({ waves: 0, lost: 500 });
});

test('board rows are parsed, and malformed ones dropped', () => {
  expect(parseDailyBoard(null)).toBeNull();
  expect(parseDailyBoard([
    { place: '1', name: 'Captain Iron Hawk', commander: 'levy', waves: 6, lost: 1, mine: false },
    { place: 2, name: 'Major Grey Wolf', commander: 'guard', waves: 6, lost: 3, mine: true },
    { place: 3, name: 'Sergeant Red Fox', commander: 'levy', waves: 2, lost: 4, mine: null },
    null, { name: 'No place' },
  ])).toEqual([
    { place: 1, name: 'Captain Iron Hawk', commander: 'levy', waves: 6, lost: 1, mine: false },
    { place: 2, name: 'Major Grey Wolf', commander: 'guard', waves: 6, lost: 3, mine: true },
    { place: 3, name: 'Sergeant Red Fox', commander: 'levy', waves: 2, lost: 4, mine: false },
  ]);
});

test('a hung or failed request settles to the fallback', async () => {
  expect(await settleWithin(Promise.resolve('ok'), 50, 'late')).toBe('ok');
  expect(await settleWithin(new Promise<string>(() => {}), 10, 'late')).toBe('late');
  expect(await settleWithin(Promise.reject(new Error('offline')), 50, null)).toBeNull();
});
