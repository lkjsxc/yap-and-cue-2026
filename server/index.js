import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createGame } from './game.js';
import { createHttp } from './http.js';
import { createInference } from './model.js';

function integer(name, fallback, min, max) {
  const value = Number(process.env[name] ?? fallback);
  if (!Number.isInteger(value) || value < min || value > max) throw new Error(`Invalid ${name}`);
  return value;
}

const host = process.env.YAP_BIND ?? '127.0.0.1';
const port = integer('YAP_PORT', 8426, 1, 65535);
const endpoint = new URL(process.env.YAP_MODEL_URL ?? 'http://127.0.0.1:8427');
const directory = resolve(process.env.YAP_DATA_DIR ?? 'var');
mkdirSync(directory, { recursive: true, mode: 0o700 });
// 0 matches the launcher's default: thinking off, and points count only the visible answer's tokens.
const thinkingBudget = integer('YAP_THINKING_BUDGET', 0, 0, 1024);
const game = createGame({ dbPath: resolve(directory, 'scores.sqlite3'), infer: createInference(endpoint, undefined, { thinkingBudget }),
  concurrentRuns: integer('YAP_CONCURRENT_RUNS', 8, 1, 8), maxWaiting: 24 });
const server = createHttp({ game, webRoot: fileURLToPath(new URL('../web/', import.meta.url)),
  origin: process.env.YAP_ORIGIN, proxyAddress: process.env.YAP_PROXY_ADDRESS,
  async ready() {
    return fetch(new URL('/health', endpoint), { signal: AbortSignal.timeout(1000) })
      .then(async (response) => { await response.body?.cancel(); return response.ok; }, () => false);
  } });

server.listen(port, host, () => console.log(`yap&cue listening on ${host}:${port}`));
async function shutdown() {
  server.close();
  await game.close();
}
process.once('SIGTERM', shutdown);
process.once('SIGINT', shutdown);
