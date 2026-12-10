import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { challengeById, challengeDetails, challenges, randomChallenge, rules } from './challenges.js';
import { GameError } from './game.js';

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const runPath = /^\/api\/runs\/([a-f0-9-]{36})(?:\/(events))?$/i;
const entryPath = /^\/api\/leaderboard\/([a-f0-9-]{36})$/i;
const terminalStates = new Set(['finished', 'failed', 'cancelled']);
const staticTypes = new Map(Object.entries({ html: 'text/html; charset=utf-8', css: 'text/css; charset=utf-8',
  js: 'text/javascript; charset=utf-8', mjs: 'text/javascript; charset=utf-8', svg: 'image/svg+xml',
  png: 'image/png', webp: 'image/webp', ico: 'image/x-icon', woff2: 'font/woff2', mp3: 'audio/mpeg' }));
const maxBody = 8192;

function json(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}

function streamRun(res, initial, readRun, activeStreams) {
  if (activeStreams.size >= 80) throw new GameError(503, '進捗を通常の通信で取得します。');
  activeStreams.add(res);
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Accel-Buffering': 'no',
  });
  let previous;
  let writtenAt = Date.now();
  let timer;
  const send = (run) => {
    const snapshot = JSON.stringify(run);
    if (snapshot !== previous) {
      const event = run.state === 'running' ? (run.phase === 'thinking' ? 'thinking' : 'token') : run.state;
      res.write(`event: ${event}\ndata: ${snapshot}\n\n`);
      previous = snapshot;
      writtenAt = Date.now();
    } else if (Date.now() - writtenAt >= 12_000) {
      res.write(': keep-alive\n\n');
      writtenAt = Date.now();
    }
    if (terminalStates.has(run.state) || res.writableLength > 65_536) res.end();
  };
  res.once('close', () => {
    activeStreams.delete(res);
    clearInterval(timer);
  });
  send(initial);
  if (res.writableEnded) return;
  timer = setInterval(() => {
    if (res.writableEnded) return;
    try { send(readRun()); } catch { res.end(); }
  }, 50);
  timer.unref();
}

async function body(req) {
  if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    throw new GameError(415, 'JSONで送信してください。');
  }
  if (Number(req.headers['content-length']) > maxBody) {
    req.resume();
    throw new GameError(413, '送信内容が大きすぎます。');
  }
  const parts = [];
  let size = 0;
  for await (const part of req.iterator({ destroyOnReturn: false })) {
    size += part.length;
    if (size > maxBody) {
      req.resume();
      throw new GameError(413, '送信内容が大きすぎます。');
    }
    parts.push(part);
  }
  let data;
  try { data = JSON.parse(Buffer.concat(parts).toString('utf8')); } catch {
    throw new GameError(400, '入力を読み取れませんでした。');
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new GameError(400, '入力を読み取れませんでした。');
  return data;
}

function loadLimiter() {
  const counters = new Map();
  let reset = 0;
  return (key) => {
    const now = Date.now();
    if (now >= reset) {
      counters.clear();
      reset = now + 60_000;
    }
    const count = (counters.get(key) ?? 0) + 1;
    if (count > 120 || (counters.size >= 2048 && !counters.has(key))) {
      throw new GameError(429, '送信が続いているため、少し待ってからお試しください。');
    }
    counters.set(key, count);
  };
}

export function createHttp({ game, webRoot, origin, proxyAddress, ready, onError = console.error }) {
  const limit = loadLimiter();
  const activeStreams = new Set();
  return createServer({ requestTimeout: 12_000, headersTimeout: 8_000, keepAliveTimeout: 5_000 }, async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; form-action 'self'");
    try {
      const { pathname, searchParams } = new URL(req.url, 'http://local.invalid');
      const { method, headers } = req;
      if (pathname === '/healthz' && method === 'GET') {
        const ok = await ready();
        return json(res, ok ? 200 : 503, { ok });
      }
      if (pathname === '/api/challenges' && method === 'GET') return json(res, 200, { challenges, rules });
      if (pathname === '/api/challenges/random' && method === 'GET') return json(res, 200, randomChallenge(searchParams.get('exclude')));
      if (pathname.startsWith('/api/challenges/') && method === 'GET') {
        const challenge = challengeById.get(pathname.slice('/api/challenges/'.length));
        if (!challenge) throw new GameError(404, 'お題が見つかりませんでした。');
        return json(res, 200, challengeDetails(challenge));
      }
      if (pathname === '/api/leaderboard' && method === 'GET') return json(res, 200, { entries: game.leaderboard() });
      if (pathname === '/api/today' && method === 'GET') return json(res, 200, game.today());
      if (pathname.startsWith('/api/') && ['POST', 'PATCH', 'DELETE'].includes(method)) {
        const allowed = origin ?? `http://${headers.host}`;
        if (headers.origin && headers.origin !== allowed) throw new GameError(403, '同じサイトから操作してください。');
      }
      if (pathname === '/api/runs' && method === 'POST') {
        const key = headers['idempotency-key'];
        if (key && !uuid.test(key)) throw new GameError(400, '送信IDが不正です。');
        const peer = req.socket.remoteAddress;
        const forwarded = peer === proxyAddress ? headers['x-real-ip'] : undefined;
        limit(forwarded || peer);
        return json(res, 202, game.open(await body(req), key));
      }
      const match = runPath.exec(pathname);
      if (match && uuid.test(match[1])) {
        const [, id, action] = match;
        if (!action && method === 'GET') return json(res, 200, game.get(id));
        if (!action && method === 'PATCH') return json(res, 200, game.updatePrompt(id, (await body(req)).prompt));
        if (!action && method === 'DELETE') return json(res, 200, game.cancel(id));
        if (action === 'events' && method === 'GET') return streamRun(res, game.get(id), () => game.get(id), activeStreams);
      }
      const entry = entryPath.exec(pathname);
      if (entry && uuid.test(entry[1]) && method === 'GET') return json(res, 200, game.entry(entry[1]));
      if (entry && uuid.test(entry[1]) && method === 'DELETE') {
        return json(res, 200, game.removeEntry(entry[1], (await body(req)).removalKey));
      }
      if ((method === 'GET' || method === 'HEAD') && !pathname.startsWith('/api/')) {
        const file = pathname === '/' ? 'index.html' : pathname.slice(1);
        const type = staticTypes.get(file.split('.').at(-1));
        if (type && /^(?:[a-zA-Z0-9][a-zA-Z0-9_-]*\/)*[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(file)) {
          const content = await readFile(join(webRoot, file)).catch((error) => {
            if (error.code !== 'ENOENT' && error.code !== 'EISDIR') throw error;
            return undefined;
          });
          if (content) {
            res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-cache', 'Content-Length': content.length });
            return res.end(method === 'HEAD' ? undefined : content);
          }
        }
      }
      json(res, 404, { error: 'ページが見つかりません。' });
    } catch (error) {
      if (!(error instanceof GameError)) onError('HTTP request failed:', error.message);
      if (!res.destroyed && !res.headersSent) {
        json(res, error instanceof GameError ? error.status : 500,
          { error: error instanceof GameError ? error.message : 'サーバーで問題が起きました。' });
      }
    }
  });
}
