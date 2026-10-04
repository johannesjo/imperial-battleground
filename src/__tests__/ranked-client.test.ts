import { afterEach, expect, spyOn, test } from 'bun:test';
import { getRankedClient, RankedError, rankedRequest } from '../ranked';
import { commitDeployment, forgetFormation, storedFormation, submitTurn } from '../online-match';
import { verifyFormation } from '../online-core';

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
