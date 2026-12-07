import { createHash, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { challengeById, hitsCue, rules } from './challenges.js';

const WAIT = 'queued';
const RUN = 'running';
const interrupted = '通信が途中で切れました。もう一度チャレンジしてください。';
const oneDay = 24 * 60 * 60 * 1000;

export class GameError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function cleanLanes(value) {
  if (!Array.isArray(value) || value.length !== rules.lanes) {
    throw new GameError(400, `お題を${rules.lanes}つ選んでください。`);
  }
  const lanes = value.map((lane) => {
    const challenge = challengeById.get(lane?.challengeId);
    const prompt = typeof lane?.prompt === 'string' ? lane.prompt.trim().normalize('NFC') : '';
    if (!challenge || !prompt || [...prompt].length > rules.maxPromptChars || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/u.test(prompt)) {
      throw new GameError(400, `有効なお題と、${rules.maxPromptChars}文字以内のプロンプトを入力してください。`);
    }
    return { challengeId: challenge.id, phrase: challenge.phrase, difficulty: challenge.difficulty,
      points: challenge.points, prompt, score: 0, trials: Array.from({ length: rules.trials }, (_, i) => ({
        index: i + 1, state: 'waiting', text: '', hit: null,
      })) };
  });
  if (new Set(lanes.map((lane) => lane.challengeId)).size !== rules.lanes) {
    throw new GameError(400, `違うお題を${rules.lanes}つ選んでください。`);
  }
  return lanes;
}

function signature(lanes, sorted = false) {
  const pairs = lanes.map(({ challengeId, prompt }) => [challengeId, prompt]);
  if (sorted) pairs.sort(([left], [right]) => left.localeCompare(right, 'en'));
  return createHash('sha256').update(JSON.stringify(pairs)).digest('hex');
}

function settleUnfinished(run, error) {
  run.state = 'failed';
  run.error = error;
  for (const lane of run.lanes) {
    for (const trial of lane.trials) {
      if (trial.state === 'running' || trial.state === 'waiting') trial.state = 'failed';
    }
  }
}

export function createGame({ dbPath, infer, concurrentRuns = 2, maxWaiting = 24, onError = console.error }) {
  const db = new DatabaseSync(dbPath, { timeout: 5000 });
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS runs (
      id TEXT PRIMARY KEY, request_key TEXT UNIQUE, signature TEXT NOT NULL,
      rank_key TEXT NOT NULL, state TEXT NOT NULL, created_at INTEGER NOT NULL,
      published INTEGER NOT NULL DEFAULT 0, score INTEGER NOT NULL DEFAULT 0, data TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS board ON runs (published, score DESC, created_at, id);
    CREATE UNIQUE INDEX IF NOT EXISTS ranked_prompts ON runs (rank_key) WHERE published = 1;
  `);
  const find = db.prepare('SELECT * FROM runs WHERE id = ?');
  const findRequest = db.prepare('SELECT * FROM runs WHERE request_key = ?');
  const findRank = db.prepare('SELECT id FROM runs WHERE rank_key = ? AND published = 1');
  const insert = db.prepare('INSERT INTO runs (id, request_key, signature, rank_key, state, created_at, data) VALUES (?, ?, ?, ?, ?, ?, ?)');
  const update = db.prepare('UPDATE runs SET state = ?, published = ?, score = ?, data = ? WHERE id = ?');
  const cleanup = db.prepare("DELETE FROM runs WHERE published = 0 AND created_at < ? AND state NOT IN ('queued', 'running')");
  const rank = db.prepare("SELECT data FROM runs WHERE published = 1 AND json_array_length(data, '$.lanes') = ? ORDER BY score DESC, created_at ASC, id ASC LIMIT 60");
  const persist = (run) => update.run(run.state, +run.published, run.score, JSON.stringify(run), run.id);

  for (const row of db.prepare("SELECT data FROM runs WHERE state IN ('queued', 'running')").all()) {
    const run = JSON.parse(row.data);
    settleUnfinished(run, interrupted);
    persist(run);
  }
  cleanup.run(Date.now() - oneDay);

  const queue = [];
  const live = new Map();
  const active = new Map();
  let closing = false;
  const prune = setInterval(() => cleanup.run(Date.now() - oneDay), 60 * 60 * 1000);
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

  async function playTrial(run, lane, trial, signal) {
    trial.state = RUN;
    try {
      const text = await infer({ prompt: lane.prompt, challengeId: lane.challengeId, index: trial.index, signal,
        onText: (text) => { if (!signal.aborted) trial.text = text; } });
      if (signal.aborted) return;
      trial.text = text;
      trial.hit = hitsCue(text, lane.phrase);
      trial.state = 'done';
      if (trial.hit) {
        lane.score += lane.points;
        run.score += lane.points;
      }
    } catch (error) {
      if (signal.aborted) return;
      trial.state = 'failed';
      onError('Inference trial failed:', error.message);
    }
  }

  async function play(run, signal) {
    run.state = RUN;
    persist(run);
    for (let index = 0; index < rules.trials && !signal.aborted; index++) {
      await Promise.all(run.lanes.map((lane) => playTrial(run, lane, lane.trials[index], signal)));
      if (signal.aborted) return;
      if (run.lanes.some((lane) => lane.trials[index].state === 'failed')) {
        settleUnfinished(run, '生成が途中で止まりました。もう一度チャレンジしてください。');
        persist(run);
        return;
      }
      persist(run);
    }
    if (!signal.aborted) {
      run.state = 'finished';
      persist(run);
    }
  }

  function schedule() {
    while (!closing && active.size < concurrentRuns && queue.length) {
      const id = queue.shift();
      const run = live.get(id);
      const controller = new AbortController();
      const task = play(run, controller.signal).catch((error) => {
        onError('Game execution failed:', error.message);
        if (!controller.signal.aborted) {
          settleUnfinished(run, interrupted);
          persist(run);
        }
      }).finally(() => {
        active.delete(id);
        live.delete(id);
        schedule();
      });
      active.set(id, { controller, task });
    }
  }

  return {
    open({ lanes: rawLanes }, key) {
      const lanes = cleanLanes(rawLanes);
      const fingerprint = signature(lanes);
      const previous = key ? findRequest.get(key) : undefined;
      if (previous) {
        if (previous.signature !== fingerprint) throw new GameError(409, '同じ送信IDを別の入力に使えません。');
        return snapshot(load(previous.id));
      }
      if (closing) throw new GameError(503, '再起動中です。少し待ってから試してください。');
      if (queue.length >= maxWaiting) throw new GameError(429, 'ただいま満席です。少し待ってからお試しください。');
      const now = Date.now();
      const run = { id: randomUUID(), state: WAIT, createdAt: new Date(now).toISOString(),
        lanes, score: 0, published: false, error: null };
      insert.run(run.id, key ?? null, fingerprint, signature(lanes, true), WAIT, now, JSON.stringify(run));
      live.set(run.id, run);
      queue.push(run.id);
      schedule();
      return snapshot(run);
    },
    get: (id) => snapshot(load(id)),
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
    publish(id, visible) {
      const run = load(id);
      if (run.published === visible) return snapshot(run);
      if (run.state !== 'finished' || run.score === 0) {
        throw new GameError(409, '得点がある完了済みの結果を公開できます。');
      }
      if (visible && run.lanes.length !== rules.lanes) {
        throw new GameError(409, `現在は、お題${rules.lanes}つで遊んだ結果を公開できます。`);
      }
      if (visible && findRank.get(signature(run.lanes, true))) {
        throw new GameError(409, 'このお題とプロンプトの組み合わせはすでにランキングにあります。');
      }
      run.published = visible;
      persist(run);
      return snapshot(run);
    },
    leaderboard() {
      return rank.all(rules.lanes).map(({ data }, i) => {
        const { createdAt, score, lanes } = JSON.parse(data);
        return { rank: i + 1, score, createdAt, lanes: lanes.map(({ phrase, difficulty, prompt, score }) => ({ phrase, difficulty, prompt, score })) };
      });
    },
    async close() {
      closing = true;
      clearInterval(prune);
      const pending = [...queue, ...active.keys()];
      for (const id of pending) {
        const run = live.get(id);
        if (run.state !== WAIT && run.state !== RUN) continue;
        settleUnfinished(run, 'サーバーを再起動しました。もう一度チャレンジしてください。');
        persist(run);
      }
      queue.length = 0;
      const tasks = [...active.values()];
      for (const { controller } of tasks) controller.abort();
      await Promise.allSettled(tasks.map(({ task }) => task));
      db.close();
    },
  };
}
