// Measure one representative non-stream completion after timing workloads.
// The game path separately records actual user-facing end-to-end latency.
import { rows } from '../player-bank.mjs';
import { SYSTEM_PROMPT } from '../../server/model.js';
const port = Number(process.argv[2]);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('Local port required');
const row = rows.find(r => r.index === 25 && r.kind === 'long');
const request = {messages: [{role: 'system', content: process.env.YAP_EVAL_SERVER_SYSTEM ?? SYSTEM_PROMPT}, {role: 'user', content: row.prompt}],
  stream: false, cache_prompt: false, max_tokens: Number(process.env.YAP_EVAL_SERVER_CAP ?? 1024),
  seed: (row.seed + Number(process.env.YAP_EVAL_SEED_OFFSET ?? 0)) & 0x7fffffff};
const start = performance.now();
const response = await fetch('http://127.0.0.1:' + port + '/v1/chat/completions', {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(request), signal: AbortSignal.timeout(120000)});
if (!response.ok) throw Error('Profile HTTP ' + response.status);
const json = await response.json();
console.log(JSON.stringify({row, request, elapsedMs: performance.now() - start, timings: json.timings, usage: json.usage, choice: json.choices?.[0]}, null, 2));
