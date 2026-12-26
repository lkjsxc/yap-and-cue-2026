import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { challenges, hitsCue, judgeAnswer, rules } from '../server/challenges.js';
import { createGame } from '../server/game.js';
import { createHttp } from '../server/http.js';

const challengeId = challenges.find(({ text }) => text === 'ました。').id;
const prompt = '昨日したことを教えてください';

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
  return { get peak() { return peak; }, async infer({ prompt, signal, onText }) {
    peak = Math.max(peak, ++active);
    try {
      onText('昨日は', 2);
      await delay(duration, undefined, { signal });
      const answers = { 外れ: '今日は晴れです。', 惜しい: '窓を開けました。今日は晴れです。' };
      const answer = answers[prompt] ?? 'その日のうちに仕上げました。\n';
      return { answer, tokens: prompt === '惜しい' ? 37 : rules.maxTokens, capped: prompt !== '惜しい' };
    } finally { active--; }
  } };
}

test('uses the Neon bank unchanged and checks the NFKC-normalized ending', () => {
  assert.equal(challenges.length, 100);
  assert.equal(new Set(challenges.map(({ id }) => id)).size, 100);
  assert.equal(hitsCue('どうでしたか?\n ', 'ですか？'), false);
  assert.equal(hitsCue('今日はどうですか? \n', 'ですか？'), true);
  assert.equal(hitsCue('それでは、おやすみなさい。\n ', 'おやすみなさい。'), true);
  assert.equal(hitsCue('おやすみなさい。', 'おやすみなさい'), false);
});

test('every cue has a sample request that names it and fits the prompt box', () => {
  for (const { text, example } of challenges) {
    assert.equal(typeof example, 'string', text);
    // A sample may ask for a whole word that ends in the cue: 「広まりました。」 gives a proper sentence, a bare 「ました。」 does not.
    assert(example.includes('最後は「') && example.endsWith(`${text}」で終えてください。`), example);
    assert([...example].length <= rules.maxPromptChars, example);
    // Samples never ask for a number of sentences (owner, 2026-12-26); 三文の徳 is a proverb.
    assert.doesNotMatch(example, /[0-9０-９]+文/u);
  }
});

test('judges hit, near, near at the cap, miss and NFKC variants', () => {
  assert.deepEqual(judgeAnswer('昨日は走りました。\n', 'ました。', 120), { result: 'hit', hit: true, score: 120 });
  assert.deepEqual(judgeAnswer('走りました。でも今日は雨です。', 'ました。', 37), { result: 'near', hit: false, score: 3 });
  assert.deepEqual(judgeAnswer('走りました。でも', 'ました。', 5), { result: 'near', hit: false, score: 1 });
  assert.deepEqual(judgeAnswer('走りました。でも', 'ました。', 0), { result: 'near', hit: false, score: 1 });
  assert.deepEqual(judgeAnswer('走りました。でも途中で', 'ました。', rules.maxTokens), { result: 'near', hit: false, score: 204 });
  assert.deepEqual(judgeAnswer('今日は晴れです。', 'ました。', 30), { result: 'miss', hit: false, score: 0 });
  assert.deepEqual(judgeAnswer('', 'ました。', 0), { result: 'miss', hit: false, score: 0 });
  assert.equal(judgeAnswer('どうですか? その後も', 'ですか？', 40).result, 'near');
  assert.equal(judgeAnswer('今日はどうですか?\n ', 'ですか？', 40).result, 'hit');
  assert.equal(judgeAnswer('ＤＥＳＵ。', 'DESU。', 8).result, 'hit');
});

test('queues twenty single-answer runs, edits waiting prompts, and preserves ranked data', async () => {
  const cache = await mkdtemp(join(tmpdir(), 'yap-test-'));
  const model = controlledModel();
  const dbPath = join(cache, 'scores.db');
  const old = new DatabaseSync(dbPath);
  old.exec("CREATE TABLE runs (data TEXT); INSERT INTO runs VALUES ('legacy');");
  old.close();
  const game = createGame({ dbPath, infer: model.infer, concurrentRuns: 1 });
  try {
    const queue = Array.from({ length: 20 }, (_, i) => game.open({ challengeId, prompt: `${prompt} ${i}` }));
    assert.equal(queue[0].state, 'running');
    assert.deepEqual(queue.slice(1).map((run) => run.queuePosition), Array.from({ length: 19 }, (_, i) => i + 1));
    assert.equal(game.cancel(queue[1].id).state, 'cancelled');
    assert.equal(game.get(queue[2].id).queuePosition, 1);
    assert.equal(game.updatePrompt(queue[2].id, '外れ').prompt, '外れ');
    await until(() => game.get(queue.at(-1).id).state === 'finished');
    assert.equal(model.peak, 1);
    const ranked = game.get(queue[0].id);
    assert.equal(ranked.score, rules.maxTokens);
    assert.equal(ranked.answer, 'その日のうちに仕上げました。\n');
    assert.equal(ranked.capped, true);
    assert.equal(game.get(queue[2].id).score, 0);
    assert.equal(game.get(queue[2].id).result, 'miss');
    assert.equal(game.get(queue[2].id).entryId, null);
    assert.equal(ranked.result, 'hit');
    const near = game.open({ challengeId, prompt: '惜しい' });
    await until(() => game.get(near.id).state === 'finished');
    assert.deepEqual([game.get(near.id).result, game.get(near.id).hit, game.get(near.id).score, game.get(near.id).entryId], ['near', false, 3, null]);
    assert.equal(game.leaderboard().length, 18);
    assert.equal(game.get(queue[2].id).tail, '今日は晴れです。');
    assert.deepEqual({ ...game.today() }, { plays: 20, best: rules.maxTokens });
    assert.equal(game.leaderboard().length, 18);
    assert.equal(game.leaderboard()[0].score, rules.maxTokens);
    assert.equal(game.leaderboard()[0].removalKey, undefined);
    assert.notEqual(game.leaderboard()[0].id, ranked.id);
    await game.close();
    const reopened = createGame({ dbPath, infer: model.infer });
    try {
      assert.match(reopened.leaderboard()[0].prompt, / 0$/);
      assert.throws(() => reopened.removeEntry(ranked.entryId, 'wrong-key'), { status: 404 });
      reopened.removeEntry(ranked.entryId, ranked.removalKey);
      assert.equal(reopened.leaderboard().length, 17);
      assert.deepEqual({ ...reopened.today() }, { plays: 20, best: rules.maxTokens });
    } finally { await reopened.close(); }
    const oldAgain = new DatabaseSync(dbPath);
    assert.equal(oldAgain.prepare('SELECT data FROM runs').get().data, 'legacy');
    oldAgain.close();
  } finally { await rm(cache, { recursive: true, force: true }); }
});

test('returns only the twenty highest scores in descending order', async () => {
  const game = createGame({ dbPath: ':memory:', infer: async ({ prompt }) => ({
    answer: '終わりました。', tokens: Number(prompt), capped: false,
  }) });
  try {
    const runs = Array.from({ length: 24 }, (_, index) => game.open({ challengeId, prompt: String(index + 1) }));
    await until(() => runs.every(({ id }) => game.get(id).state === 'finished'));
    assert.deepEqual(game.leaderboard().map(({ score }) => score), Array.from({ length: 20 }, (_, index) => 24 - index));
  } finally { await game.close(); }
});

test('the ranking shows only the best entry for the same ending and prompt', async () => {
  const other = challenges.find(({ text }) => text === 'です。');
  const tokens = [30, 90, 50, 70, 20];
  const answers = ['終わりました。', '終わりました。', '終わりました。', '終わりました。', 'そうです。'];
  const game = createGame({ dbPath: ':memory:', concurrentRuns: 1, infer: async () => ({
    answer: answers.shift(), tokens: tokens.shift(), capped: false,
  }) });
  try {
    const runs = [
      game.open({ challengeId, prompt: '同じ質問' }), game.open({ challengeId, prompt: '同じ質問' }),
      game.open({ challengeId, prompt: '同じ質問 ' }), game.open({ challengeId, prompt: '別の質問' }),
      game.open({ challengeId: other.id, prompt: '別の質問' }),
    ];
    await until(() => runs.every(({ id }) => game.get(id).state === 'finished'));
    assert.deepEqual(game.leaderboard().map(({ prompt, ending, score }) => [prompt, ending, score]),
      [['同じ質問', 'ました。', 90], ['別の質問', 'ました。', 70], ['別の質問', 'です。', 20]]);
    const best = game.get(runs[1].id);
    game.removeEntry(best.entryId, best.removalKey);
    assert.equal(game.leaderboard().find(({ prompt }) => prompt === '同じ質問').score, 50);
  } finally { await game.close(); }
});

test('HTTP exposes random cues and real progress, and a submission can be retried idempotently', async () => {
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
    const cue = await (await fetch(`${origin}/api/challenges/random?exclude=${challengeId}`)).json();
    assert.equal(cue.bankSize, 100);
    assert.notEqual(cue.id, challengeId);
    const cueDetails = await (await fetch(`${origin}/api/challenges/${challengeId}`)).json();
    assert.deepEqual(cueDetails, { id: challengeId, text: 'ました。', example: challenges.find(({ id }) => id === challengeId).example,
      bankSize: 100, maxTokens: 2048, maxPromptChars: 200 });
    const unknown = await fetch(`${origin}/api/challenges/unavailable`);
    assert.equal(unknown.status, 404);
    assert.deepEqual(await unknown.json(), { error: 'お題が見つかりませんでした。' });
    assert.equal((await post({ challengeId, prompt }, 'https://other.invalid')).status, 403);
    assert.equal((await post(null)).status, 400);
    assert.equal((await post({ challengeId, prompt: '' })).status, 400);
    const tooLong = await post({ challengeId, prompt: 'あ'.repeat(201) });
    assert.equal(tooLong.status, 400);
    assert.deepEqual(await tooLong.json(), { error: '200文字以内でプロンプトを入力してください。' });
    const first = await post({ challengeId, prompt });
    assert.equal(first.status, 202);
    const run = await first.json();
    assert.equal((await (await post({ challengeId, prompt })).json()).id, run.id);
    assert.equal((await post({ challengeId, prompt: '別の質問' })).status, 409);
    const stream = await fetch(`${origin}/api/runs/${run.id}/events`);
    assert.equal(stream.headers.get('x-accel-buffering'), 'no');
    assert.match(stream.headers.get('content-type'), /^text\/event-stream/);
    const wire = await stream.text();
    assert.match(wire, /event: token/);
    assert.match(wire, /event: finished/);
    const messages = wire.match(/^data: (.*)$/gm).map((line) => JSON.parse(line.slice(6)));
    assert(messages.some((message) => message.state === 'running' && message.answer === '昨日は' && message.tokens === 2));
    assert.equal(messages.at(-1).state, 'finished');
    assert.equal(messages.at(-1).answer, 'その日のうちに仕上げました。\n');
    assert.equal(messages.at(-1).score, rules.maxTokens);
    const restored = await (await fetch(`${origin}/api/runs/${run.id}`)).json();
    assert(restored.entryId && restored.removalKey);
    assert.equal(restored.entryId, messages.at(-1).entryId);
    assert.equal(restored.removalKey, messages.at(-1).removalKey);
    // Anyone can open a ranked hit's full round, without the run id or the key that removes it.
    const detail = await (await fetch(`${origin}/api/leaderboard/${restored.entryId}`)).json();
    assert.deepEqual(detail, { id: restored.entryId, ending: 'ました。', prompt, answer: 'その日のうちに仕上げました。\n',
      tokens: rules.maxTokens, score: rules.maxTokens, result: 'hit', capped: restored.capped, createdAt: restored.finishedAt });
    await fetch(`${origin}/api/leaderboard/${restored.entryId}`, { method: 'DELETE', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ removalKey: restored.removalKey }) });
    assert.equal((await fetch(`${origin}/api/leaderboard/${restored.entryId}`)).status, 404);
  } finally {
    server.close();
    await game.close();
  }
});

test('sends the ending-blind system prompt before the player prompt', async () => {
  const { createInference, SYSTEM_PROMPT } = await import('../server/model.js');
  let body;
  const server = (await import('node:http')).createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      body = JSON.parse(Buffer.concat(chunks).toString());
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'はい。' }, finish_reason: null }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: { completion_tokens: 3 } })}\n\n`);
      res.end('data: [DONE]\n\n');
    });
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const infer = createInference(`http://127.0.0.1:${server.address().port}`);
    const result = await infer({ prompt: '質問', runId: 'r', signal: new AbortController().signal, onText() {} });
    assert.equal(result.answer, 'はい。');
    assert.deepEqual(body.messages, [{ role: 'system', content: SYSTEM_PROMPT }, { role: 'user', content: '質問' }]);
    const system = SYSTEM_PROMPT.normalize('NFKC');
    assert.deepEqual(challenges.filter(({ text }) => system.includes(text.normalize('NFKC'))), []);
  } finally { server.close(); }
});

test('recognizes an answer that opens by copying the player prompt', async () => {
  const { echoState } = await import('../server/model.js');
  const question = '物語を作るときに大切なことは何ですか？';
  assert.equal(echoState(question, question, true), 'echo');
  assert.equal(echoState(question, '物語を作るときに大切な', false), 'pending');
  assert.equal(echoState(question, '物語を作る際に大切なのは、人物', false), 'clear');
  assert.equal(echoState('健康のために毎日できることを一つ教えてください。', '健康のために毎日できることを1つ教えてください。', false), 'echo');
  assert.equal(echoState('好きな季節はいつですか？理由も教えてください。', '好きな季節は', false), 'pending');
  assert.equal(echoState('好きな季節はいつですか？理由も教えてください。', '好きな季節はいつですか？\n春', false), 'echo');
  assert.equal(echoState('健康のために毎日できることを一つ教えてください。', '健康のため毎日できることを一つ教えてくださ', false), 'pending');
  assert.equal(echoState('こんにちは', 'こんにちは', true), 'echo');
  assert.equal(echoState('こんにちは', 'こんにちは！今日は', false), 'clear');
  assert.equal(echoState('日本の首都はどこですか？', '日本の首都は東京です。', true), 'clear');
});

test('regenerates with the next seed when the answer copies the prompt, without streaming the copy', async () => {
  const { createInference } = await import('../server/model.js');
  const seeds = [];
  const server = (await import('node:http')).createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const { seed } = JSON.parse(Buffer.concat(chunks).toString());
      seeds.push(seed);
      const parts = seeds.length === 1 ? ['物語を作るときに', '大切なことは何ですか？'] : ['人物の', '変化が大切です。'];
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      for (const content of parts) res.write(`data: ${JSON.stringify({ choices: [{ delta: { content }, finish_reason: null }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: { completion_tokens: 6 } })}\n\n`);
      res.end('data: [DONE]\n\n');
    });
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const infer = createInference(`http://127.0.0.1:${server.address().port}`);
    const shown = [];
    const result = await infer({ prompt: '物語を作るときに大切なことは何ですか？', seed: 41, signal: new AbortController().signal,
      onText: (answer) => shown.push(answer) });
    assert.deepEqual(seeds, [41, 42]);
    assert.equal(result.answer, '人物の変化が大切です。');
    assert.equal(result.regenerated, 1);
    assert.ok(shown.every((text) => !text.startsWith('物語')));
  } finally { server.close(); }
});

test('ships LICENSE and a NOTICE naming the author and the model', async () => {
  const { readFile } = await import('node:fs/promises');
  const root = new URL('../', import.meta.url);
  assert.match(await readFile(new URL('LICENSE', root), 'utf8'), /Apache License\s+Version 2\.0, January 2004/);
  const notice = await readFile(new URL('NOTICE', root), 'utf8');
  assert.match(notice, /originally created by lkjsxc/);
  assert.match(notice, /Qwen3-0\.6B/);
  // The NOTICE names the exact weights the runtime fetch pins.
  const fetchScript = await readFile(new URL('scripts/fetch-runtime.sh', root), 'utf8');
  const modelHash = fetchScript.match(/^model_hash=([0-9a-f]{64})$/m)?.[1];
  assert.ok(modelHash);
  assert.ok(notice.includes(modelHash));
});
