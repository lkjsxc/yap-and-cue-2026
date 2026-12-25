import assert from 'node:assert/strict';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { createHttp } from '../server/http.js';
import { active, ago, chars, num, resultOf } from '../web/js/util.js';

test('the page and every script it imports are served as JavaScript modules', async (t) => {
  const server = createHttp({ game: {}, ready: async () => true, webRoot: fileURLToPath(new URL('../web/', import.meta.url)) });
  t.after(() => { server.closeAllConnections(); server.close(); });
  await once(server.listen(0, '127.0.0.1'), 'listening');
  const base = `http://127.0.0.1:${server.address().port}/`;
  const page = await (await fetch(base)).text();
  const queue = [...page.matchAll(/<script src="([^"]+)" type="module">/g)].map((m) => new URL(m[1], base).href);
  assert.equal(queue.length, 1);
  const seen = new Set();
  while (queue.length) {
    const url = queue.pop();
    if (seen.has(url)) continue;
    seen.add(url);
    const res = await fetch(url);
    assert.equal(res.status, 200, url);
    assert.match(res.headers.get('content-type'), /^text\/javascript/);
    for (const [, path] of (await res.text()).matchAll(/^import .* from '([^']+)';$/gm)) queue.push(new URL(path, url).href);
  }
  assert.ok(seen.size > 5, `only ${seen.size} modules found`);
});

test('client helpers count characters, format numbers and tell results apart', () => {
  assert.equal(chars('猫🐈'), 2);
  assert.equal(num(1024), '1,024');
  assert.equal(num(undefined), '0');
  assert.equal(active(null), false);
  assert.equal(active({ state: 'queued' }), true);
  assert.equal(active({ state: 'failed' }), false);
  assert.equal(resultOf({ result: 'near', hit: false }), 'near');
  assert.equal(resultOf({ hit: true }), 'hit');
  assert.equal(resultOf({}), 'miss');
});

test('relative times read naturally at each boundary', () => {
  const before = (seconds) => ago(new Date(Date.now() - seconds * 1000).toISOString());
  assert.equal(before(0), 'たった今');
  assert.equal(before(60), '1分前');
  assert.equal(before(3600), '1時間前');
  assert.equal(before(86400), '1日前');
  assert.equal(ago('not a date'), '');
});
