import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { createGameSync } from '../game-sync.mjs';
import { normalizeGuest, updateCache } from '../luma-checkin-poller.mjs';

const origin = 'https://game.example.invalid';
const guest = { email: 'Builder@Example.invalid', username: '小明', checkedInAt: '2026-01-01T08:30:00.000Z' };

async function waitForDelivery(sync) {
  const deadline = Date.now() + 5000;
  while (sync.status().pending && Date.now() < deadline) await delay(10);
  assert.equal(sync.status().pending, 0);
  return sync.status().last;
}

test('unset or credential-bearing origins disable sync without revealing a URL', t => {
  const fetch = t.mock.method(globalThis, 'fetch', () => new Response());
  for (const url of ['', 'ftp://example.invalid', 'https://name:pass@game.example.invalid', origin + '?key=private']) {
    const sync = createGameSync({ GAME_SERVER_URL: url });
    sync.enqueue([guest]);
    assert.equal(sync.gameServerUrl, '');
    assert.deepEqual(sync.status(), { enabled: false, pending: 0, last: null });
  }
  assert.equal(fetch.mock.callCount(), 0);
});

test('new Luma and manual records share a minimal, deduplicated payload and retry twice', async t => {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    calls.push({ url, ...init });
    if (calls.length === 1) throw new Error('sensitive upstream error');
    return new Response('sensitive remote body', { status: calls.length === 2 ? 503 : 200 });
  });
  const sync = createGameSync({ GAME_SERVER_URL: origin + '/', GAME_SYNC_TOKEN: 'test-token' });
  const baseline = updateCache({ initialized: false, seen: [] }, []);
  const { newGuests } = updateCache(baseline.cache, [normalizeGuest({
    user_name: guest.username, user_email: guest.email, checked_in_at: guest.checkedInAt,
  })]);
  sync.enqueue(newGuests);
  sync.enqueue([{ email: 'not-an-email' }, { ...guest, codes: ['private'] },
    { name: 'Leo', email: 'leo@example.invalid', at: guest.checkedInAt, mail: 'private' }]);
  assert.equal(calls.length, 0);
  assert.equal(sync.status().pending, 2);
  const last = await waitForDelivery(sync);
  assert.equal(last.ok, true);
  assert.equal(last.attempts, 3);
  assert.equal(calls.length, 3);
  for (const { url, method, body, headers, redirect } of calls) {
    assert.equal(url, origin + '/api/checkins/sync');
    assert.equal(method, 'POST');
    assert.equal(redirect, 'error');
    assert.equal(headers.authorization, 'Bearer test-token');
    assert.deepEqual(JSON.parse(body), { checkins: [
      { email: 'builder@example.invalid', name: '小明', checkedInAt: guest.checkedInAt },
      { email: 'leo@example.invalid', name: 'Leo', checkedInAt: guest.checkedInAt },
    ] });
  }
  assert.doesNotMatch(JSON.stringify(sync.status()), /test-token|@|sensitive|private/);
});

test('delivery failures are bounded and do not prevent later sync', async t => {
  let count = 0;
  t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: ++count <= 3 ? 401 : 200 }));
  const sync = createGameSync({ GAME_SERVER_URL: origin });
  sync.enqueue([guest]);
  const failed = await waitForDelivery(sync);
  assert.equal(count, 3);
  assert.equal(failed.ok, false);
  assert.equal(failed.error, 'HTTP 401');
  sync.enqueue([guest]);
  assert.equal((await waitForDelivery(sync)).ok, true);
  assert.equal(count, 4);
});
