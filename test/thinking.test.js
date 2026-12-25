import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { challenges, rules } from '../server/challenges.js';
import { createInference } from '../server/model.js';
import { createGame } from '../server/game.js';
import { createHttp } from '../server/http.js';

const challenge = challenges.find(({ text }) => text === 'ました。');
const cue = challenge.text;
const prompt = '昨日のことを説明してください。';
const event = (delta, predicted_n) => ({ choices: [{ delta, finish_reason: null }], timings: { predicted_n } });
const stop = (completion_tokens, reason = 'stop') => ({ choices: [{ delta: {}, finish_reason: reason }], usage: { completion_tokens } });

async function mockModel(t, stream, tokenize = async () => [1, 2, 3]) {
  const requests = [];
  const server = createServer(async (req, res) => {
    try {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks));
      requests.push({ path: req.url, body });
      if (req.url === '/tokenize') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ tokens: await tokenize(body) }));
      }
      assert.equal(req.url, '/v1/chat/completions');
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const send = (chunk) => res.write(`data: ${JSON.stringify(chunk)}\n\n`);
      await stream(send, body);
      res.end('data: [DONE]\n\n');
    } catch (error) { res.destroy(error); }
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  return { requests, endpoint: `http://127.0.0.1:${server.address().port}` };
}

async function readStream(response) {
  const wire = await response.text();
  return wire.trim().split('\n\n').map(frame => {
    const [type, data] = frame.split('\n');
    return [type.slice(7), JSON.parse(data.slice(6))];
  });
}

test('thinking progress is separate in SSE, polling, scoring, and ranked data', async t => {
  const secret = `NOT AN ANSWER ${prompt} ${cue}`;
  const visible = '昨日は雨が降りました。';
  const model = await mockModel(t, async send => {
    send(event({ role: 'assistant' }, 1));
    send(event({ reasoning_content: secret }, 13));
    await delay(200);
    send(event({ content: '昨日は雨が' }, 15));
    await delay(100);
    send(event({ content: '降りました。' }, 20));
    send(stop(21));
  }, async body => {
    assert.deepEqual(body, { content: visible, add_special: false, parse_special: false });
    return [2, 4, 6, 8, 10];
  });
  const directory = await mkdtemp(join(tmpdir(), 'yap-thinking-test-'));
  const game = createGame({ dbPath: join(directory, 'scores.sqlite3'), infer: createInference(model.endpoint, 3000, { thinkingBudget: 64 }) });
  const http = createHttp({ game, ready: async () => true }).listen(0, '127.0.0.1');
  await once(http, 'listening');
  t.after(async () => { http.closeAllConnections(); http.close(); await game.close(); await rm(directory, { recursive: true, force: true }); });
  const origin = `http://127.0.0.1:${http.address().port}`;
  const run = await (await fetch(`${origin}/api/runs`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ challengeId: challenge.id, prompt }) })).json();
  const response = await fetch(`${origin}/api/runs/${run.id}/events`);
  await delay(80);
  const polled = await (await fetch(`${origin}/api/runs/${run.id}`)).json();
  assert.equal(polled.phase, 'thinking');
  assert.equal(polled.answer, '');
  assert.equal(polled.tokens, 0);
  const frames = await readStream(response);
  const thinking = frames.find(([type]) => type === 'thinking');
  assert(thinking, 'thinking event missing');
  assert.equal(thinking[1].thinkingTokens, 13);
  assert.equal(thinking[1].answer, '');
  assert.equal(thinking[1].tokens, 0);
  assert(frames.some(([type, snapshot]) => type === 'token' && snapshot.answer && snapshot.tokens < 13));
  const [type, result] = frames.at(-1);
  assert.equal(type, 'finished');
  assert.equal(result.answer, visible);
  assert.equal(result.tokens, 5);
  assert.equal(result.score, 5);
  assert.equal(result.result, 'hit');
  assert.equal(result.thinkingTokens, 13);
  assert(!JSON.stringify(frames).includes('NOT AN ANSWER'));
  assert.equal(game.leaderboard()[0].score, 5);
  assert.equal(game.get(run.id).answer, visible);
  assert.equal(model.requests.length, 2);
});

test('reasoning that ends on the cue without a visible answer is not a hit', async t => {
  const model = await mockModel(t, async send => {
    send(event({ reasoning_content: `末尾の指定は${cue}` }, rules.maxTokens));
    send(stop(rules.maxTokens, 'length'));
  });
  const infer = createInference(model.endpoint, 3000, { thinkingBudget: 64 });
  let visible = 0;
  const result = await infer({ prompt, runId: 'reason-only', signal: new AbortController().signal, onText: () => visible++ });
  assert.equal(result.answer, '');
  assert.equal(result.tokens, 0);
  assert.equal(result.capped, true);
  assert.equal(visible, 0);
  assert.equal(model.requests.length, 1);
});

test('a copied answer is retried without scoring the first attempt or thinking', async t => {
  let attempts = 0;
  const model = await mockModel(t, async send => {
    if (++attempts === 1) {
      send(event({ reasoning_content: 'plan one' }, 20));
      send(event({ content: prompt }, 30));
      send(stop(31));
    } else {
      send(event({ reasoning_content: 'plan two' }, 4));
      send(event({ content: '雨が降りました。' }, 12));
      send(stop(13));
    }
  }, async body => { assert.equal(body.content, '雨が降りました。'); return [7, 8]; });
  const answers = [], thinking = [];
  const infer = createInference(model.endpoint, 3000, { thinkingBudget: 64 });
  const result = await infer({ prompt, runId: 'retry', signal: new AbortController().signal, onThinking: n => thinking.push(n), onText: (a, n) => answers.push([a, n]) });
  assert.equal(result.regenerated, 1);
  assert.equal(result.tokens, 2);
  assert.equal(result.reasoningTokens, 4);
  assert.deepEqual(thinking, [20, 4]);
  assert(answers.every(([a]) => a === '雨が降りました。'));
});

test('a thinking-capable non-thinking control uses visible answer tokenization', async t => {
  const model = await mockModel(t, async send => {
    send(event({ content: '雨が降りました。' }, 8));
    send(stop(9));
  });
  const infer = createInference(model.endpoint, 3000, { thinkingBudget: 0 });
  const result = await infer({ prompt, runId: 'control', signal: new AbortController().signal, onText() {} });
  assert.equal(result.tokens, 3);
  assert.equal(result.reasoningTokens, 0);
});

test('does not treat a late reasoning segment as answer text or points', async t => {
  const model = await mockModel(t, async send => {
    send(event({ content: '雨が降りました。' }, 8));
    send(event({ reasoning_content: 'not answer' }, 9));
    send(stop(10));
  });
  const infer = createInference(model.endpoint, 3000, { thinkingBudget: 64 });
  await assert.rejects(infer({ prompt, runId: 'late', signal: new AbortController().signal, onText() {} }), /Unexpected reasoning/);
});

test('rejects raw thinking tags in the visible channel, including split tags', async t => {
  const model = await mockModel(t, async send => {
    send(event({ content: '<thi' }, 1));
    send(event({ content: 'nk>not a visible answer</think>' }, 8));
    send(stop(9));
  });
  const infer = createInference(model.endpoint, 3000, { thinkingBudget: 64 });
  const seen = [];
  await assert.rejects(infer({ prompt, runId: 'unparsed', signal: new AbortController().signal, onText: a => seen.push(a) }), /Unparsed reasoning tag/);
  assert(seen.every(a => !a.includes('not a visible answer')));
  assert.equal(model.requests.length, 1);
});

test('cancelling during thinking never creates a score or an entry', async t => {
  const model = await mockModel(t, async send => {
    send(event({ reasoning_content: `plan ends ${cue}` }, 10));
    await delay(350);
    send(event({ content: '晴れました。' }, 15));
    send(stop(16));
  });
  const directory = await mkdtemp(join(tmpdir(), 'yap-cancel-thinking-'));
  const game = createGame({ dbPath: join(directory, 'scores.sqlite3'), infer: createInference(model.endpoint, 3000, { thinkingBudget: 64 }) });
  t.after(async () => { await game.close(); await rm(directory, { recursive: true, force: true }); });
  const opened = game.open({ challengeId: challenge.id, prompt });
  for (let i = 0; i < 50 && game.get(opened.id).phase !== 'thinking'; i++) await delay(5);
  assert.equal(game.get(opened.id).phase, 'thinking');
  const cancelled = game.cancel(opened.id);
  assert.equal(cancelled.state, 'cancelled');
  assert.equal(cancelled.answer, '');
  assert.equal(cancelled.tokens, 0);
  assert.equal(cancelled.score, 0);
  await delay(400);
  assert.equal(game.get(opened.id).state, 'cancelled');
  assert.deepEqual(game.leaderboard(), []);
});

test('model launcher explicitly configures bounded reasoning and compact KV cache', async t => {
  const { mkdir, writeFile } = await import('node:fs/promises');
  const { spawnSync } = await import('node:child_process');
  const runtime = await mkdtemp(join(tmpdir(), 'yap-thinking-launcher-'));
  t.after(() => rm(runtime, { recursive: true, force: true }));
  await mkdir(join(runtime, 'llama-b13044'));
  await writeFile(join(runtime, 'llama-b13044', 'llama-server'), '#!/bin/sh\nprintf "%s\\n" "$@"\n', { mode: 0o755 });
  const env = { PATH: process.env.PATH, YAP_RUNTIME_DIR: runtime, YAP_MODEL_PATH: '/tmp/verified.gguf', YAP_MODEL_SLOTS: '4', YAP_MODEL_KV_CACHE_TYPE: 'q8_0', YAP_MODEL_CACHE_RAM_MIB: '128' };
  const launch = (budget) => spawnSync('sh', ['scripts/run-model.sh'], { env: { ...env, YAP_THINKING_BUDGET: budget }, encoding: 'utf8' });
  const bounded = launch('32');
  assert.equal(bounded.status, 0, bounded.stderr);
  for (const expected of ['--model\n/tmp/verified.gguf', '--threads\n2', '--parallel\n4', '--ctx-size\n12288', '--reasoning\non', '--reasoning-format\ndeepseek', '--reasoning-budget\n32', '--cache-type-k\nq8_0', '--cache-type-v\nq8_0', '--cache-ram\n128']) assert(bounded.stdout.includes(expected), expected);
  const off = launch('0');
  assert.equal(off.status, 0, off.stderr);
  assert(off.stdout.includes('--reasoning\noff'));
  // With nothing set, the launcher runs the public game's setup: thinking off, q8_0 K/V, 128 MiB prompt cache.
  const plain = spawnSync('sh', ['scripts/run-model.sh'], { env: { PATH: process.env.PATH, YAP_RUNTIME_DIR: runtime }, encoding: 'utf8' });
  assert.equal(plain.status, 0, plain.stderr);
  for (const expected of ['--parallel\n8', '--ctx-size\n24576', '--reasoning\noff', '--reasoning-budget\n0', '--cache-type-k\nq8_0', '--cache-type-v\nq8_0', '--cache-ram\n128']) assert(plain.stdout.includes(expected), expected);
  // The workers are pinned only when there are exactly two CPUs, one for each.
  const { availableParallelism } = await import('node:os');
  if (availableParallelism() > 2) assert(!plain.stdout.includes('--cpu-mask'));
  const pair = spawnSync('taskset', ['-c', '0,1', 'sh', 'scripts/run-model.sh'], { env: { PATH: process.env.PATH, YAP_RUNTIME_DIR: runtime }, encoding: 'utf8' });
  if (pair.status === 0) assert(pair.stdout.includes('--cpu-mask\n3\n--cpu-strict\n1'));
  assert.notEqual(launch('1025').status, 0);
  assert.notEqual(launch('oops').status, 0);
});
