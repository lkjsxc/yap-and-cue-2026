import { createHash, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { challengeById, judgeAnswer, rules } from './challenges.js';

const WAIT = 'queued';
const RUN = 'running';
const oneDay = 24 * 60 * 60 * 1000;
const jstOffset = 9 * 60 * 60 * 1000;
const interrupted = '生成が途中で止まりました。もう一度お試しください。';

export class GameError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const digest = (text) => createHash('sha256').update(text).digest('hex');

function cleanPrompt(value) {
  const prompt = typeof value === 'string' ? value.trim().normalize('NFC') : '';
  if (!prompt || [...prompt].length > rules.maxPromptChars || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/u.test(prompt)) {
    throw new GameError(400, `${rules.maxPromptChars}文字以内でプロンプトを入力してください。`);
  }
  return prompt;
}

export function createGame({ dbPath, infer, concurrentRuns = 8, maxWaiting = 24, onError = console.error }) {
  const db = new DatabaseSync(dbPath, { timeout: 5000 });
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS cue_runs (
      id TEXT PRIMARY KEY, request_key TEXT UNIQUE, request_hash TEXT NOT NULL,
      state TEXT NOT NULL, created_at INTEGER NOT NULL, finished_at INTEGER,
      score INTEGER NOT NULL DEFAULT 0, entry_id TEXT UNIQUE, removal_hash TEXT, data TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS cue_board ON cue_runs (score DESC, finished_at, id) WHERE entry_id IS NOT NULL;
    CREATE INDEX IF NOT EXISTS cue_finished_at ON cue_runs (finished_at) WHERE state = 'finished';
  `);
  const find = db.prepare('SELECT data FROM cue_runs WHERE id = ?');
  const findRequest = db.prepare('SELECT id, request_hash FROM cue_runs WHERE request_key = ?');
  const findEntry = db.prepare('SELECT removal_hash, data FROM cue_runs WHERE entry_id = ?');
  const insert = db.prepare('INSERT INTO cue_runs (id, request_key, request_hash, state, created_at, data) VALUES (?, ?, ?, ?, ?, ?)');
  const update = db.prepare('UPDATE cue_runs SET state = ?, finished_at = ?, score = ?, entry_id = ?, removal_hash = ?, data = ? WHERE id = ?');
  const cleanup = db.prepare("DELETE FROM cue_runs WHERE entry_id IS NULL AND created_at < ? AND state NOT IN ('queued', 'running')");
  const rank = db.prepare('SELECT data FROM cue_runs WHERE entry_id IS NOT NULL ORDER BY score DESC, finished_at ASC, id ASC');
  const today = db.prepare("SELECT count(*) AS plays, coalesce(max(score), 0) AS best FROM cue_runs WHERE state = 'finished' AND finished_at >= ? AND finished_at < ?");
  function persist(run) {
    update.run(run.state, run.finishedAt ? Date.parse(run.finishedAt) : null, run.score, run.entryId,
      run.removalKey ? digest(run.removalKey) : null, JSON.stringify(run), run.id);
  }
  function fail(run, message = interrupted) {
    run.state = 'failed';
    run.error = message;
    persist(run);
  }
  for (const row of db.prepare("SELECT data FROM cue_runs WHERE state IN ('queued', 'running')").all()) fail(JSON.parse(row.data));
  cleanup.run(Date.now() - 2 * oneDay);

  const queue = [];
  const live = new Map();
  const active = new Map();
  let closing = false;
  const prune = setInterval(() => cleanup.run(Date.now() - 2 * oneDay), 60 * 60 * 1000);
  prune.unref();

  function snapshot(run) {
    return { ...run, queuePosition: run.state === WAIT ? queue.indexOf(run.id) + 1 : 0 };
  }
  function load(id) {
    const pending = live.get(id);
    if (pending) return pending;
    const row = find.get(id);
    if (!row) throw new GameError(404, 'このチャレンジは見つかりませんでした。');
    return JSON.parse(row.data);
  }

  async function play(run, signal) {
    run.state = RUN;
    persist(run);
    const result = await infer({ prompt: run.prompt, runId: run.id, signal,
      onThinking: (thinkingTokens) => {
        if (signal.aborted) return;
        run.phase = 'thinking';
        run.thinkingTokens = thinkingTokens;
        run.answer = '';
        run.tokens = 0;
      },
      onText: (answer, tokens) => {
        if (signal.aborted) return;
        if (answer) run.phase = 'answering';
        run.answer = answer;
        run.tokens = tokens;
      } });
    if (signal.aborted) return;
    run.phase = 'answering';
    run.thinkingTokens = result.reasoningTokens ?? 0;
    run.answer = result.answer;
    run.tokens = result.tokens;
    run.capped = result.capped;
    const judged = judgeAnswer(run.answer, run.ending, run.tokens);
    run.result = judged.result;
    run.hit = judged.hit;
    run.tail = [...run.answer.trimEnd()].slice(-8).join('');
    run.score = judged.score;
    run.finishedAt = new Date().toISOString();
    if (run.result === 'hit' && run.score > 0) {
      run.entryId = randomUUID();
      run.removalKey = randomUUID();
    }
    run.state = 'finished';
    persist(run);
  }

  function schedule() {
    while (!closing && active.size < concurrentRuns && queue.length) {
      const id = queue.shift();
      const run = live.get(id);
      const controller = new AbortController();
      const task = play(run, controller.signal).catch((error) => {
        if (controller.signal.aborted) return;
        onError('Inference failed:', error.message);
        fail(run);
      }).finally(() => {
        active.delete(id);
        live.delete(id);
        schedule();
      });
      active.set(id, { controller, task });
    }
  }

  return {
    open({ challengeId, prompt: value }, key) {
      const challenge = challengeById.get(challengeId);
      if (!challenge) throw new GameError(400, 'お題を選び直してください。');
      const prompt = cleanPrompt(value);
      const fingerprint = digest(JSON.stringify([challengeId, prompt]));
      const previous = key ? findRequest.get(key) : undefined;
      if (previous) {
        if (previous.request_hash !== fingerprint) throw new GameError(409, '同じ送信IDを別の入力に使えません。');
        return snapshot(load(previous.id));
      }
      if (closing) throw new GameError(503, '再起動中のため、少し待ってからお試しください。');
      if (queue.length >= maxWaiting) throw new GameError(429, '満席のため、少し待ってからお試しください。');
      const now = Date.now();
      const run = { id: randomUUID(), state: WAIT, challengeId, ending: challenge.text, prompt,
        createdAt: new Date(now).toISOString(), finishedAt: null, answer: '', tokens: 0, hit: null, result: null, score: 0,
        phase: 'waiting', thinkingTokens: 0, capped: false, tail: '', entryId: null, removalKey: null, error: null };
      insert.run(run.id, key ?? null, fingerprint, WAIT, now, JSON.stringify(run));
      live.set(run.id, run);
      queue.push(run.id);
      schedule();
      return snapshot(run);
    },
    get: (id) => snapshot(load(id)),
    updatePrompt(id, value) {
      const run = load(id);
      if (run.state !== WAIT) throw new GameError(409, '生成が始まったため、次の回で編集してください。');
      run.prompt = cleanPrompt(value);
      persist(run);
      return snapshot(run);
    },
    cancel(id) {
      const run = load(id);
      if (run.state !== WAIT && run.state !== RUN) return snapshot(run);
      const queued = queue.indexOf(id);
      if (queued !== -1) queue.splice(queued, 1);
      run.state = 'cancelled';
      persist(run);
      active.get(id)?.controller.abort();
      if (queued !== -1) live.delete(id);
      return snapshot(run);
    },
    removeEntry(id, key) {
      const row = findEntry.get(id);
      if (!row || typeof key !== 'string' || digest(key) !== row.removal_hash) {
        throw new GameError(404, 'このランキング結果は見つかりませんでした。');
      }
      const run = JSON.parse(row.data);
      run.entryId = run.removalKey = null;
      persist(run);
      return snapshot(run);
    },
    // A ranked hit's full round for everyone. The ranking already shows its prompt; the answer is the model's
    // reply to that prompt alone. The run id and removal key stay private, so only the player can remove it.
    entry(id) {
      const row = findEntry.get(id);
      if (!row) throw new GameError(404, 'このランキング結果は見つかりませんでした。');
      const { entryId, ending, prompt, answer, tokens, score, capped, finishedAt } = JSON.parse(row.data);
      return { id: entryId, ending, prompt, answer, tokens, score, result: 'hit', capped, createdAt: finishedAt };
    },
    leaderboard() {
      // One row per ending and prompt: rows arrive best first, so the first one seen is the best.
      const seen = new Set();
      const board = [];
      for (const { data } of rank.iterate()) {
        const { entryId, prompt, ending, score, finishedAt } = JSON.parse(data);
        const key = JSON.stringify([ending.normalize('NFKC'), prompt.normalize('NFKC').trim()]);
        if (seen.has(key)) continue;
        seen.add(key);
        board.push({ id: entryId, prompt, ending, score, createdAt: finishedAt });
        if (board.length === 20) break;
      }
      return board;
    },
    today() {
      const start = Math.floor((Date.now() + jstOffset) / oneDay) * oneDay - jstOffset;
      return today.get(start, start + oneDay);
    },
    async close() {
      closing = true;
      clearInterval(prune);
      for (const id of [...queue, ...active.keys()]) {
        const run = live.get(id);
        if (run.state === WAIT || run.state === RUN) fail(run, 'サーバーを再起動しました。もう一度お試しください。');
      }
      queue.length = 0;
      const tasks = [...active.values()];
      for (const { controller } of tasks) controller.abort();
      await Promise.allSettled(tasks.map(({ task }) => task));
      db.close();
    },
  };
}
