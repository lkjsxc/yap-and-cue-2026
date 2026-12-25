// Local-only seeded HTTP replay harness; same game, inference, and SSE implementation as production.
// Usage: node scripts/player-eval-server.mjs MODEL_PORT APP_PORT DATA_DIR [thinking-budget]
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createGame } from '../server/game.js';
import { createHttp } from '../server/http.js';
import { createInference } from '../server/model.js';
import { rules } from '../server/challenges.js';
import { rows } from './player-bank.mjs';
const [modelPort, appPort, directory, budget] = process.argv.slice(2);
if (![modelPort, appPort].every(p => /^\d+$/.test(p ?? '') && Number(p) > 0 && Number(p) <= 65535) || !directory?.startsWith('/tmp/')) throw Error('Expected local ports and temporary data directory');
const endpoint = new URL(`http://127.0.0.1:${modelPort}`);
const infer = createInference(endpoint, undefined, budget === undefined ? undefined : { thinkingBudget: Number(budget) });
const seedOffset = Number(process.env.YAP_EVAL_SEED_OFFSET ?? 0);
if (!Number.isSafeInteger(seedOffset) || seedOffset < 0 || seedOffset > 0x7fffffff) throw Error('Invalid seed offset');
const system = process.env.YAP_EVAL_SERVER_SYSTEM;
const cap = Number(process.env.YAP_EVAL_SERVER_CAP ?? rules.maxTokens);
if (!Number.isInteger(cap) || cap < 1 || cap > rules.maxTokens) throw Error('Invalid experiment cap');
if (system !== undefined || cap !== rules.maxTokens || process.env.YAP_EVAL_SERVER_CACHE === 'off') {
  const fetchModel = globalThis.fetch;
  globalThis.fetch = (url, init) => {
    if (new URL(url).href !== new URL('/v1/chat/completions', endpoint).href) return fetchModel(url, init);
    const body = JSON.parse(init.body);
    if (system !== undefined) body.messages[0].content = system;
    body.max_tokens = cap;
    if (process.env.YAP_EVAL_SERVER_CACHE === 'off') body.cache_prompt = false;
    return fetchModel(url, {...init, body: JSON.stringify(body)});
  };
}
const seeds = new Map(rows.map(({prompt, seed}) => [prompt.normalize('NFC'), (seed + seedOffset) & 0x7fffffff]));
const game = createGame({ dbPath: join(directory, 'scores.sqlite3'), concurrentRuns: 8,
  infer: input => infer({ ...input, seed: seeds.get(input.prompt) }) });
// This loopback-only fixture simulates separate players through the real proxy-aware limiter.
const server = createHttp({ game, proxyAddress: '127.0.0.1', webRoot: fileURLToPath(new URL('../web/', import.meta.url)),
  ready: async () => fetch(new URL('/health', endpoint), { signal: AbortSignal.timeout(1000) }).then(async response => { await response.body?.cancel(); return response.ok; }, () => false) });
server.listen(Number(appPort), '127.0.0.1');
async function shutdown() { server.closeAllConnections(); server.close(); await game.close(); }
process.once('SIGTERM', shutdown);
process.once('SIGINT', shutdown);
