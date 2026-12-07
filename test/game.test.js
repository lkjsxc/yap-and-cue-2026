import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { challenges, hitsCue } from '../server/challenges.js';
import { createGame } from '../server/game.js';
import { createHttp } from '../server/http.js';

const lanes = [{ challengeId: 'past', prompt: '昨日したことを教えてください' }];

async function until(check) {
  for (let iteration = 0; iteration < 600; iteration++) {
    const result = check();
    if (result) return result;
    await delay(5);
  }
  throw new Error('Timed out');
}

function controlledModel(duration = 10) {
  let active = 0;
  let peak = 0;
  return { get peak() { return peak; }, async infer({ challengeId, signal, onText }) {
    peak = Math.max(peak, ++active);
    try {
      const phrase = challenges.find((item) => item.id === challengeId).phrase;
      onText('もう少し');
      await delay(duration, undefined, { signal });
      return `その日のうちに仕上げ${phrase}\n`;
    } finally { active--; }
  } };
}

test('checks the exact final phrase, excluding trailing whitespace', () => {
  assert.equal(hitsCue('それでは、おやすみなさい\n ', 'おやすみなさい'), true);
  assert.equal(hitsCue('おやすみなさい。', 'おやすみなさい'), false);
  assert.equal(hitsCue('「おやすみなさい」と言った', 'おやすみなさい'), false);
});

test('twenty players queue fairly with one answer per prompt, and ranking survives restart', async () => {
  const cache = await mkdtemp(join(tmpdir(), 'yap-test-'));
  const model = controlledModel();
  const dbPath = join(cache, 'scores.db');
  const game = createGame({ dbPath, infer: model.infer, concurrentRuns: 1 });
  try {
    const queue = Array.from({ length: 20 }, (_, i) => game.open({ lanes: lanes.map((lane) => ({ ...lane, prompt: `${lane.prompt} ${i}` })) }));
    assert.equal(queue[0].state, 'running');
    assert.deepEqual(queue.slice(1).map((run) => run.queuePosition), Array.from({ length: 19 }, (_, i) => i + 1));
    assert.equal(game.cancel(queue[1].id).state, 'cancelled');
    assert.equal(game.get(queue[2].id).queuePosition, 1);
    await until(() => game.get(queue.at(-1).id).state === 'finished');
    assert.equal(model.peak, 1);
    assert.equal(game.get(queue[0].id).score, 100);
    assert.deepEqual(game.get(queue[0].id).lanes[0].trials, [
      { index: 1, state: 'done', text: 'その日のうちに仕上げました。\n', hit: true },
    ]);
    assert.equal(game.leaderboard().length, 0);
    assert.equal(game.publish(queue[0].id, true).published, true);
    assert.equal(game.leaderboard()[0].score, 100);
    assert.equal(game.leaderboard()[0].id, undefined);
    await game.close();
    const reopened = createGame({ dbPath, infer: model.infer });
    try {
      assert.match(reopened.leaderboard()[0].lanes[0].prompt, / 0$/);
      reopened.publish(queue[0].id, false);
      assert.deepEqual(reopened.leaderboard(), []);
    } finally { await reopened.close(); }
  } finally { await rm(cache, { recursive: true, force: true }); }
});

test('HTTP rejects malformed inputs and retries a submission idempotently', async () => {
  const model = controlledModel(250);
  const game = createGame({ dbPath: ':memory:', infer: model.infer });
  const server = createHttp({ game, webRoot: new URL('../web/', import.meta.url).pathname, ready: () => true });
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const origin = `http://127.0.0.1:${server.address().port}`;
    const key = randomUUID();
    const post = (data, from = origin) => fetch(`${origin}/api/runs`, { method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key, Origin: from }, body: JSON.stringify(data) });
    assert.equal((await post({ lanes }, 'https://other.invalid')).status, 403);
    assert.equal((await post(null)).status, 400);
    assert.equal((await post({ lanes: [] })).status, 400);
    assert.equal((await post({ lanes: [...lanes, { challengeId: 'was', prompt: '昨日はどんな日でしたか？' }] })).status, 400);
    const first = await post({ lanes });
    assert.equal(first.status, 202);
    const run = await first.json();
    assert.equal((await (await post({ lanes })).json()).id, run.id);
    assert.equal((await post({ lanes: [{...lanes[0], prompt: '別の質問'}] })).status, 409);
    assert.equal((await fetch(`${origin}/api/runs/${run.id}/publish`, { method: 'POST' })).status, 409);
    assert.equal((await fetch(`${origin}/healthz`)).status, 200);
    const stream = await fetch(`${origin}/api/runs/${run.id}/events`);
    assert.equal(stream.headers.get('x-accel-buffering'), 'no');
    assert.match(stream.headers.get('content-type'), /^text\/event-stream/);
    const messages = (await stream.text()).match(/^data: (.*)$/gm).map((line) => JSON.parse(line.slice(6)));
    assert(messages.some((message) => message.state === 'running' && message.lanes[0].trials[0].text === 'もう少し'));
    assert.equal(messages.at(-1).state, 'finished');
    assert.equal(messages.at(-1).lanes[0].trials[0].text, 'その日のうちに仕上げました。\n');
  } finally {
    server.close();
    await game.close();
  }
});
