import assert from 'node:assert/strict';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { challengeDetails, challenges } from '../server/challenges.js';
import { createGame } from '../server/game.js';
import { createHttp } from '../server/http.js';

// Just enough of a page for the round module; the game server behind it is the real one with a stub model.
function element() {
  let text = '';
  return { hidden: false, disabled: false, value: '', className: '', style: {}, scrollTop: 0, scrollHeight: 0, clientHeight: 0,
    get textContent() { return text; }, set textContent(value) { text = String(value); },
    append(...parts) { for (const part of parts) text += typeof part === 'string' ? part : part.textContent; },
    classList: { add() {}, toggle() {} }, addEventListener() {}, focus() {}, scrollIntoView() {},
    querySelector: () => null, getBoundingClientRect: () => ({ bottom: 0 }) };
}
const page = new Map();
globalThis.document = { createElement: element,
  getElementById: (id) => page.get(id) ?? page.set(id, element()).get(id) };
globalThis.CSS = { supports: () => true };
globalThis.matchMedia = () => ({ matches: false });
globalThis.innerHeight = 800;

const realFetch = globalThis.fetch;
let origin;
let draw;
globalThis.fetch = async (path, options) => (path.startsWith('/api/challenges/random')
  ? Response.json(challengeDetails(await draw())) : realFetch(new URL(path, origin), options));
globalThis.EventSource = class {
  constructor(path) { this.listeners = new Map(); this.stop = new AbortController(); this.read(path).catch(() => {}); }
  addEventListener(name, listener) { this.listeners.set(name, listener); }
  close() { this.stop.abort(); }
  async read(path) {
    const response = await realFetch(new URL(path, origin), { signal: this.stop.signal });
    let buffer = '';
    for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
      buffer += chunk;
      for (let end = buffer.indexOf('\n\n'); end !== -1; end = buffer.indexOf('\n\n')) {
        const [, name, data] = /^event: (.*)\ndata: (.*)$/.exec(buffer.slice(0, end)) ?? [];
        buffer = buffer.slice(end + 2);
        if (name) this.listeners.get(name)?.({ data });
      }
    }
  }
};
globalThis.window = globalThis;

const { el, state } = await import('../web/js/dom.js');
const { refresh } = await import('../web/js/form.js');
const round = await import('../web/js/round.js');

const cue = (text) => challenges.find((challenge) => challenge.text === text);
const press = () => round.submit({ preventDefault() {} });
const type = (text) => { el.prompt.value = text; refresh(); round.scheduleEdit(); };
async function until(check) {
  for (let i = 0; i < 400; i++) { if (check()) return; await delay(5); }
  throw new Error('Timed out');
}

async function serve(t, infer) {
  const game = createGame({ dbPath: ':memory:', infer, concurrentRuns: 1 });
  const server = createHttp({ game, ready: async () => true }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  origin = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => { round.abandon(); server.closeAllConnections(); server.close(); await game.close(); });
  return game;
}

test('an edit made just before a waiting run starts does not stay on screen as the question answered', async (t) => {
  let release;
  const first = new Promise((resolve) => { release = resolve; });
  const asked = [];
  const game = await serve(t, async ({ prompt }) => {
    asked.push(prompt);
    if (asked.length === 1) await first;
    else await delay(1200);
    return { answer: '家に帰りました。', tokens: 5, capped: false };
  });
  draw = async () => cue('ました。');
  game.open({ challengeId: cue('ました。').id, prompt: '先の人の質問' });
  await round.freshRound();
  type('犬の話をしてください');
  await press();
  assert.equal(state.run.state, 'queued');
  type('猫の話をしてください');
  release();
  await until(() => state.run.state === 'running');
  assert.equal(asked[1], '犬の話をしてください');
  await delay(600);
  assert.equal(el.prompt.value, '犬の話をしてください');
  assert.match(el.status.textContent, /送った時点の質問で答えています/);
  await until(() => state.run.state === 'finished');
});

test('a question cannot be sent for the old cue while the next cue is loading', async (t) => {
  const game = await serve(t, async () => { await delay(100); return { answer: '家に帰りました。', tokens: 5, capped: false }; });
  draw = async () => cue('ました。');
  await round.freshRound();
  type('昨日の話をしてください');
  let arrive;
  draw = () => new Promise((resolve) => { arrive = resolve; });
  const change = round.changeCue();
  const sent = press();
  arrive(cue('です。'));
  await Promise.all([change, sent]);
  await delay(300);
  assert.equal(el.ending.textContent, 'です。');
  assert.equal(state.run, null, `the screen shows です。 but the answer is judged on ${state.run?.ending}`);
  assert.equal(game.leaderboard().length, 0);
  // The new cue takes the same question as usual.
  await press();
  assert.equal(state.run.ending, 'です。');
});
