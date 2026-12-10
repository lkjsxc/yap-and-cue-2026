// Local-only seeded HTTP replay harness; same game, inference, and SSE implementation as production.
// Usage: node scripts/player-eval-server.mjs MODEL_PORT APP_PORT DATA_DIR [thinking-budget]
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createGame } from '../server/game.js';
import { createHttp } from '../server/http.js';
import { createInference } from '../server/model.js';
import { rows } from './player-bank.mjs';
const [modelPort, appPort, directory, budget] = process.argv.slice(2);
if (![modelPort, appPort].every(p => /^\d+$/.test(p ?? '') && Number(p) > 0 && Number(p) <= 65535) || !directory?.startsWith('/tmp/')) throw Error('Expected local ports and temporary data directory');
const endpoint = new URL(`http://127.0.0.1:${modelPort}`);
const infer = createInference(endpoint, 120_000, budget === undefined ? undefined : { thinkingBudget: Number(budget) });
const seeds = new Map(rows.map(({prompt, seed}) => [prompt.normalize('NFC'), seed]));
const game = createGame({ dbPath: join(directory, 'scores.sqlite3'), concurrentRuns: 8,
  infer: input => infer({ ...input, seed: seeds.get(input.prompt) }) });
// This loopback-only fixture simulates separate players through the real proxy-aware limiter.
const server = createHttp({ game, proxyAddress: '127.0.0.1', webRoot: fileURLToPath(new URL('../web/', import.meta.url)),
  ready: async () => fetch(new URL('/health', endpoint), { signal: AbortSignal.timeout(1000) }).then(async response => { await response.body?.cancel(); return response.ok; }, () => false) });
server.listen(Number(appPort), '127.0.0.1');
async function shutdown() { server.closeAllConnections(); server.close(); await game.close(); }
process.once('SIGTERM', shutdown);
process.once('SIGINT', shutdown);
