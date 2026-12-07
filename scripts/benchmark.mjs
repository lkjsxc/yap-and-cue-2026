import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

const base = new URL(process.argv[2] ?? 'http://127.0.0.1:8426');
if (!['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname)) throw new Error('Use a local staging service.');
const players = Number(process.argv[3] ?? 20);
assert(Number.isInteger(players) && players > 0 && players <= 24);
const mode = process.argv[4] ?? 'regular';
const { challenges, rules } = await request('/api/challenges');

async function request(path, options) {
  const response = await fetch(new URL(path, base), { ...options, signal: AbortSignal.timeout(5000) });
  if (!response.ok) throw new Error(`${path}: ${response.status} ${await response.text()}`);
  return response.json();
}

const start = performance.now();
const results = await Promise.all(Array.from({ length: players }, async (_, n) => {
  const picks = Array.from({ length: rules.lanes }, (_, lane) => challenges[(n + 5 * lane) % challenges.length]);
  const lanes = picks.map(({ id, phrase }) => ({ challengeId: id,
    prompt: mode === 'long'
      ? `短い童話を16文で書き、最後は改行して句点や引用符なしで${phrase}で終えてください。`
      : `次のことばだけを、かぎかっこや句点をつけず、そのまま出力してください。\n${phrase}` }));
  let run = await request('/api/runs', { method: 'POST', headers: { 'Content-Type': 'application/json',
    'Idempotency-Key': randomUUID() }, body: JSON.stringify({ lanes }) });
  const initialPlace = run.queuePosition;
  let first = null;
  let started = null;
  while (run.state === 'queued' || run.state === 'running') {
    if (run.state === 'running' && started === null) started = performance.now() - start;
    if (first === null && run.lanes.some((lane) => lane.trials.some((trial) => trial.text))) first = performance.now() - start;
    if (performance.now() - start > 180_000) throw new Error('Benchmark exceeded 180 seconds');
    await sleep(170);
    run = await request(`/api/runs/${run.id}`);
  }
  return { state: run.state, initialPlace, waitMs: Math.round(started ?? 0),
    firstMs: Math.round(first ?? 0), elapsedMs: Math.round(performance.now() - start), score: run.score,
    completed: run.lanes.flatMap((lane) => lane.trials).filter((trial) => trial.state === 'done').length,
    sample: n === 0 ? run.lanes.map(({ phrase, trials }) => ({ phrase, trials })) : undefined };
}));
const elapsed = results.map((row) => row.elapsedMs).sort((a, b) => a - b);
console.log(JSON.stringify({ players, mode, finished: results.filter((row) => row.state === 'finished').length,
  completedTrials: results.reduce((sum, row) => sum + row.completed, 0),
  p50Ms: elapsed[Math.ceil(elapsed.length * 0.5) - 1], p95Ms: elapsed[Math.ceil(elapsed.length * 0.95) - 1],
  totalMs: elapsed.at(-1), results }, null, 2));
assert(results.every((row) => row.state === 'finished' && row.completed === rules.lanes * rules.trials));
