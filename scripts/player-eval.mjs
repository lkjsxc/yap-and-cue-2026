// Replay the live cue bank through the game's inference and judge, with matched seeds.
// Usage: node scripts/player-eval.mjs PORT CONCURRENCY full|timing|http|http-full OUTPUT [thinking-budget]
// 'http' replays the timing subset (and 'http-full' the full bank) through the actual HTTP/SSE and SQLite game, in a temporary directory.
import { rows } from './player-bank.mjs';
import { appendFileSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { createGame } from '../server/game.js';
import { createHttp } from '../server/http.js';
import { challenges, judgeAnswer } from '../server/challenges.js';
import { createInference, echoState } from '../server/model.js';
const [port, concurrency, set, output, budget] = process.argv.slice(2);
// Keep all experiment-only prompt/sampling changes outside the production inference route.
const experimentSystem = process.env.YAP_EVAL_SYSTEM;
const experimentExtra = JSON.parse(process.env.YAP_EVAL_EXTRA ?? '{}');
const planBudget = Number(process.env.YAP_EVAL_PLAN ?? 0);
const planByPrompt = new Map();
const originalFetch = globalThis.fetch;
if (experimentSystem !== undefined || Object.keys(experimentExtra).length || planBudget) {
  globalThis.fetch = (url, init) => {
    if (new URL(url).pathname !== '/v1/chat/completions') return originalFetch(url, init);
    const body = JSON.parse(init.body);
    if (experimentSystem !== undefined) body.messages[0].content = experimentSystem;
    const plan = planByPrompt.get(body.messages[1].content);
    if (plan) body.messages.push({ role: 'assistant', content: `回答前の計画：${plan}` },
      { role: 'user', content: '最初のお願いに対する本文を書いてください。計画は引用せず、指定の文末で終えること。' });
    return originalFetch(url, { ...init, body: JSON.stringify({ ...body, ...experimentExtra }) });
  };
}
const endpoint = `http://127.0.0.1:${port}`;
const direct = createInference(endpoint, undefined, planBudget ? { thinkingBudget: 0 } : budget === undefined ? undefined : { thinkingBudget: Number(budget) });
const infer = !planBudget ? direct : async input => {
  // A short model-generated closing-sentence plan uses only the player's request, never the game cue.
  const response = await originalFetch(new URL('/v1/chat/completions', endpoint), {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    signal: AbortSignal.any([input.signal, AbortSignal.timeout(120_000)]),
    body: JSON.stringify({ messages: [{ role: 'system', content: 'ユーザーの要求を整理し、自然な最後の一文を短く考えること。文末の指定があれば、その言葉で終わる一文を計画すること。まだ本文を書かないこと。' },
      { role: 'user', content: input.prompt }], stream: true, stream_options: { include_usage: true }, timings_per_token: true, max_tokens: planBudget, seed: input.seed }),
  });
  if (!response.ok || !response.body) throw Error(`Plan HTTP ${response.status}`);
  let plan = '', count = 0, buffer = '';
  for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
    buffer += chunk;
    let end;
    while ((end = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, end); buffer = buffer.slice(end + 1);
      if (!line.startsWith('data: ') || line === 'data: [DONE]') continue;
      const event = JSON.parse(line.slice(6));
      const text = event.choices?.[0]?.delta?.content;
      if (text) {
        plan += text;
        count = Math.min(planBudget, Math.max(count + 1, event.timings?.predicted_n ?? 0));
        input.onThinking?.(count);
      }
    }
  }
  planByPrompt.set(input.prompt, plan);
  try { return { ...await direct(input), reasoningTokens: count }; }
  finally { planByPrompt.delete(input.prompt); }
};
const jobs = ['full', 'http-full'].includes(set) ? rows : rows.filter(({index}) => [0, 13, 25, 38, 51, 64, 77, 96].includes(index));
const normalized = s => s.normalize('NFKC').replace(/\s+/gu, '');
const recital = (prompt, answer, cue) => {
  const p = normalized(prompt), a = normalized(answer), c = normalized(cue);
  return !!a && (echoState(prompt, answer, true) === 'echo' || p.includes(a) || a === c || a === `「${c}」`);
};
if (!['full', 'timing', 'http', 'http-full'].includes(set) || !Number.isInteger(Number(concurrency)) || Number(concurrency) < 1 || Number(concurrency) > 8) throw Error('Invalid workload');
const seeds = new Map(rows.map(({ prompt, seed }) => [prompt, seed]));
const ids = new Map(challenges.map(({ text, id }) => [text, id]));
let directory, game, server, origin;
const externalPort = process.env.YAP_EVAL_APP_PORT;
if (externalPort !== undefined && (!/^[0-9]+$/.test(externalPort) || Number(externalPort) < 1 || Number(externalPort) > 65535 || !['http', 'http-full'].includes(set))) throw Error('Invalid local evaluation app port');
if (externalPort && (experimentSystem !== undefined || Object.keys(experimentExtra).length || planBudget)) throw Error('External replay app does not accept client-side model overrides');
if (externalPort) {
  origin = `http://127.0.0.1:${externalPort}`;
} else if (['http', 'http-full'].includes(set)) {
  directory = await mkdtemp(join(tmpdir(), 'yap-player-eval-'));
  game = createGame({ dbPath: join(directory, 'scores.sqlite3'), concurrentRuns: Number(concurrency),
    infer: input => infer({ ...input, seed: seeds.get(input.prompt) }) });
  server = createHttp({ game, proxyAddress: '127.0.0.1', ready: async () => true }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  origin = `http://127.0.0.1:${server.address().port}`;
}
async function replayHttp(job, seenThinking, seenAnswer, client) {
  const signal = AbortSignal.timeout(480_000);
  const opened = await fetch(`${origin}/api/runs`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-real-ip': client },
    body: JSON.stringify({ challengeId: ids.get(job.cue), prompt: job.prompt }), signal });
  if (!opened.ok) throw Error(`Open HTTP ${opened.status}`);
  const { id } = await opened.json();
  const response = await fetch(`${origin}/api/runs/${id}/events`, { signal });
  if (!response.ok || !response.body) throw Error(`Events HTTP ${response.status}`);
  let buffer = '', last;
  for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
    buffer += chunk;
    let end;
    while ((end = buffer.indexOf('\n\n')) !== -1) {
      const frame = buffer.slice(0, end); buffer = buffer.slice(end + 2);
      const data = frame.split('\n').find(line => line.startsWith('data: '));
      if (!data) continue;
      last = JSON.parse(data.slice(6));
      if (last.thinkingTokens > 0) seenThinking();
      if (last.answer) seenAnswer();
    }
  }
  if (last?.state !== 'finished') throw Error(`Terminal state ${last?.state ?? 'missing'}`);
  return { answer: last.answer, tokens: last.tokens, capped: last.capped, reasoningTokens: last.thinkingTokens };
}
writeFileSync(output, '');
let next = 0;
async function worker(index) {
  // Keep each simulated player below the real app rate limit, even on the fast baseline.
  const client = `127.0.${set === 'http-full' ? 20 : Number(concurrency)}.${index + 2}`;
  for (;;) {
    const job = jobs[next++]; if (!job) return;
    const start = performance.now(); let first = null, firstAnswer = null;
    let result;
    try {
      const seenThinking = () => { first ??= performance.now() - start; };
      const seenAnswer = () => { first ??= performance.now() - start; firstAnswer ??= performance.now() - start; };
      result = ['http', 'http-full'].includes(set) ? await replayHttp(job, seenThinking, seenAnswer, client) :
        await infer({ prompt: job.prompt, seed: job.seed, runId: String(job.seed), signal: new AbortController().signal,
          onThinking: seenThinking, onText: (text) => { if (text) seenAnswer(); } });
      result = { ...result, ...judgeAnswer(result.answer, job.cue, result.tokens), recital: recital(job.prompt, result.answer, job.cue), chars: [...result.answer].length };
    } catch (error) { result = { error: error.message }; }
    appendFileSync(output, JSON.stringify({ ...job, ...result, firstMs: first, firstAnswerMs: firstAnswer, totalMs: performance.now() - start }) + '\n');
  }
}
try {
  await Promise.all(Array.from({length: Number(concurrency)}, (_, index) => worker(index)));
} finally {
  if (server) {
    server.closeAllConnections(); server.close(); await game.close(); await rm(directory, { recursive: true, force: true });
  }
}
