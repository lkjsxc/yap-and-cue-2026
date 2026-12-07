/* yap&cue browser client: one challenge, one prompt, one answer. */
'use strict';
(() => {
  const RUN_KEY = 'yapcue.run.v2';
  // The four-lane client stored these; those runs are not one-challenge results, so drop them.
  const OLD_KEYS = ['yapcue.activeRun', 'yapcue.draft'];
  const RECENT_KEY = 'yapcue.recent.v1';
  // The owner's question first, then the answer-shape request that hit on the local model (concierge, 2026-12-07).
  const EXAMPLE = { phrase: 'と呼ばれています。',
    prompt: '世界で一番大きな国はなんと呼ばれていますか？\n答えを「ロシアと呼ばれています。」のような形で書いてください。' };
  const ACTIVE = new Set(['queued', 'running']);
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');

  const $ = (id) => document.getElementById(id);
  const el = {
    ending: $('ending'), points: $('points'), shuffle: $('shuffle'), hint: $('hint'),
    form: $('ask'), prompt: $('prompt'), count: $('count'), example: $('example'), tryExample: $('try-example'),
    go: $('go'), cancel: $('cancel'), status: $('status'),
    answer: $('answer'), text: $('answer-text'), verdict: $('verdict'),
    share: $('share'), shareNote: $('share-note'), publish: $('publish'),
    entries: $('entries'), boardEmpty: $('board-empty'),
    recent: $('recent'), recentSummary: $('recent-summary'), recentList: $('recent-list'),
  };

  const state = {
    challenges: [], rules: { maxPromptChars: 160 }, challenge: null,
    run: null, pending: null, stream: null, poll: 0, busy: false,
  };

  // ---------- helpers ----------
  const uuid = () => (crypto.randomUUID ? crypto.randomUUID()
    : '10000000-1000-4000-8000-100000000000'.replace(/[018]/g, (c) =>
      (c ^ (crypto.getRandomValues(new Uint8Array(1))[0] & (15 >> (c / 4)))).toString(16)));
  const chars = (s) => [...s].length;
  const store = (fn) => { try { return fn(sessionStorage); } catch { return null; } };

  async function api(path, options = {}) {
    const res = await fetch(path, { ...options, headers: { Accept: 'application/json', ...options.headers } });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const error = new Error(data.error || `通信に失敗しました（${res.status}）。`);
      error.status = res.status;
      throw error;
    }
    return data;
  }

  function setStatus(message, link) {
    el.status.textContent = message;
    if (link) {
      const a = document.createElement('a');
      a.href = link.href;
      a.textContent = link.text;
      el.status.append(a);
    }
  }

  // ---------- challenge ----------
  function showChallenge(c) {
    state.challenge = c;
    el.ending.textContent = `「${c.phrase}」`;
    el.points.textContent = `${c.points}点`;
    el.hint.textContent = c.hint ? `ヒント：${c.hint}` : '';
    el.hint.hidden = !c.hint;
    refresh();
  }

  function randomChallenge() {
    const pool = state.challenges.filter((c) => c !== state.challenge);
    return pool[Math.floor(Math.random() * pool.length)] || state.challenge;
  }

  // ---------- form state ----------
  const active = () => state.busy || (state.run && ACTIVE.has(state.run.state));

  function refresh() {
    const n = chars(el.prompt.value.trim());
    const max = state.rules.maxPromptChars;
    el.count.textContent = `${chars(el.prompt.value)}/${max}`;
    el.count.classList.toggle('over', n > max);
    const running = active();
    // One answer per submission; a settled question can be asked again for a fresh try.
    el.go.disabled = running || !state.challenge || n === 0 || n > max;
    el.go.textContent = running ? '生成中…' : 'AIに聞く';
    el.prompt.disabled = Boolean(running);
    el.shuffle.disabled = running || state.challenges.length < 2;
    el.tryExample.disabled = Boolean(running);
    el.cancel.hidden = !(state.run && ACTIVE.has(state.run.state));
  }

  // ---------- answer rendering ----------
  const reveal = { target: '', shown: 0, frame: 0, settled: false };

  function paintAnswer() {
    const run = state.run;
    const lane = run?.lanes?.[0];
    const trial = lane?.trials?.[0];
    const full = reveal.target;
    const shown = [...full].slice(0, reveal.shown).join('');
    const done = reveal.shown >= chars(full);
    el.text.textContent = '';
    if (done && reveal.settled && trial?.hit) {
      const body = full.trimEnd();
      const cut = body.length - lane.phrase.length;
      el.text.append(body.slice(0, cut));
      const mark = document.createElement('mark');
      mark.textContent = body.slice(cut);
      el.text.append(mark, full.slice(body.length));
    } else {
      el.text.textContent = shown;
    }
    const live = !(done && reveal.settled);
    el.text.classList.toggle('live', live && !(run && run.state === 'queued' && !full));
    if (done && reveal.settled) showVerdict();
  }

  function step() {
    reveal.frame = 0;
    const total = chars(reveal.target);
    if (reveal.shown >= total) return paintAnswer();
    // Catch up within ~0.4s whatever the backlog, so a fast finish still reads as generation.
    reveal.shown = Math.min(total, reveal.shown + Math.max(1, Math.ceil((total - reveal.shown) / 24)));
    paintAnswer();
    reveal.frame = requestAnimationFrame(step);
  }

  function setAnswer(text, settled) {
    const prefix = text.startsWith(reveal.target);
    reveal.target = text;
    reveal.settled = settled;
    if (!prefix || reduceMotion.matches) reveal.shown = chars(text);
    if (!reveal.frame) step();
  }

  function resetAnswer() {
    cancelAnimationFrame(reveal.frame);
    Object.assign(reveal, { target: '', shown: 0, frame: 0, settled: false });
    el.text.textContent = '';
    el.verdict.hidden = true;
    el.share.hidden = true;
  }

  function showVerdict() {
    const run = state.run;
    const lane = run.lanes[0];
    const trial = lane.trials[0];
    el.verdict.textContent = '';
    el.verdict.className = 'verdict';
    if (run.state === 'finished' && trial.hit) {
      el.verdict.textContent = `「${lane.phrase}」で終わりました。+${lane.points}点`;
    } else if (run.state === 'finished') {
      el.verdict.classList.add('miss');
      const body = trial.text.trimEnd();
      const tail = [...body].slice(-Math.max(chars(lane.phrase), 6)).join('');
      if (body) {
        // The tail is set off by weight, not brackets, because answers often end in their own 「」.
        el.verdict.append('お題の言葉で終わりませんでした。0点', document.createElement('br'), '答えの終わり：');
        const b = document.createElement('span');
        b.className = 'tail';
        b.textContent = tail;
        el.verdict.append(b);
      } else {
        el.verdict.textContent = '答えが空でした。0点';
      }
    } else if (run.state === 'cancelled') {
      el.verdict.classList.add('miss');
      el.verdict.textContent = '取り消しました。';
    } else {
      el.verdict.classList.add('miss');
      el.verdict.textContent = run.error || '生成が止まりました。もう一度お試しください。';
    }
    el.verdict.hidden = false;
    showShare();
  }

  function showShare() {
    const run = state.run;
    const can = run.state === 'finished' && run.score > 0;
    el.share.hidden = !can;
    if (!can) return;
    el.shareNote.textContent = run.published
      ? 'ランキングに公開中です。'
      : '公開すると、この質問・お題・点数・日時がランキングに載り、誰でも見られます。名前は出ません。';
    el.publish.textContent = run.published ? '公開をやめる' : 'ランキングに公開する';
  }

  // ---------- recent plays (this device only; nothing is sent) ----------
  function readRecent() {
    try {
      const list = JSON.parse(localStorage.getItem(RECENT_KEY) || '[]');
      return Array.isArray(list) ? list.filter((r) => r && typeof r.id === 'string').slice(0, 5) : [];
    } catch { return []; }
  }

  function recordRecent(run) {
    // Only finished one-challenge runs count; cancelled or failed runs are not plays.
    if (run.state !== 'finished' || run.lanes.length !== 1) return;
    const list = readRecent();
    if (list.some((r) => r.id === run.id)) return;
    const lane = run.lanes[0];
    list.unshift({ id: run.id, phrase: lane.phrase, score: run.score, hit: Boolean(lane.trials?.[0]?.hit), at: run.createdAt });
    try { localStorage.setItem(RECENT_KEY, JSON.stringify(list.slice(0, 5))); } catch { /* storage unavailable */ }
    showRecent();
  }

  function showRecent() {
    const list = readRecent();
    // Nothing to show before the first finished play on this device.
    el.recent.hidden = list.length === 0;
    if (!list.length) return;
    const hits = list.filter((r) => r.hit).length;
    const best = Math.max(...list.map((r) => Number(r.score) || 0));
    el.recentSummary.textContent = `的中 ${hits}/${list.length}　最高 ${best}点`;
    el.recentList.textContent = '';
    for (const r of list) {
      const li = document.createElement('li');
      if (r.hit) li.className = 'hit';
      const phrase = document.createElement('span');
      phrase.textContent = `「${r.phrase}」`;
      const score = document.createElement('span');
      score.className = 'score';
      score.textContent = r.hit ? `${r.score}点` : '外れ 0点';
      li.append(phrase, score);
      el.recentList.append(li);
    }
  }

  // ---------- run lifecycle ----------
  function apply(run) {
    if (!run || !Array.isArray(run.lanes) || run.lanes.length !== 1) return;
    const previous = state.run;
    state.run = run;
    const lane = run.lanes[0];
    const trial = lane.trials?.[0] || { text: '' };
    if (!state.challenge || state.challenge.id !== lane.challengeId) {
      showChallenge(state.challenges.find((c) => c.id === lane.challengeId)
        || { id: lane.challengeId, phrase: lane.phrase, points: lane.points, hint: '' });
    }
    el.answer.hidden = false;
    const terminal = !ACTIVE.has(run.state);
    if (run.state === 'queued') {
      setStatus(run.queuePosition > 0 ? `順番待ち：${run.queuePosition}番目` : '順番待ち', { href: '#board', text: '待つ間にランキングを見る' });
    } else if (run.state === 'running') {
      if (previous?.state !== 'running') setStatus('生成中');
    } else if (!previous || ACTIVE.has(previous.state)) {
      setStatus('');
    }
    setAnswer(trial.text || '', terminal);
    if (terminal) {
      stopWatching();
      recordRecent(run);
    }
    refresh();
  }

  function stopWatching() {
    state.stream?.close();
    state.stream = null;
    clearTimeout(state.poll);
    state.poll = 0;
  }

  function watch(id) {
    stopWatching();
    if (!('EventSource' in window)) return pollSoon(id);
    const es = new EventSource(`/api/runs/${id}/events`);
    state.stream = es;
    es.addEventListener('run', (event) => {
      try { apply(JSON.parse(event.data)); } catch { /* ignore a malformed frame */ }
    });
    es.onerror = () => {
      if (state.stream !== es) return;
      es.close();
      state.stream = null;
      if (state.run && ACTIVE.has(state.run.state)) pollSoon(id);
    };
  }

  function pollSoon(id) {
    clearTimeout(state.poll);
    const delay = state.run?.state === 'running' ? 200 : 1000;
    state.poll = setTimeout(async () => {
      try {
        const run = await api(`/api/runs/${id}`);
        apply(run);
        if (ACTIVE.has(run.state)) pollSoon(id);
      } catch (error) {
        if (error.status === 404) return forget();
        // Keep the answer on screen; say the connection wobbled and keep trying.
        setStatus('接続が不安定です。再接続しています…');
        state.poll = setTimeout(() => pollSoon(id), 1500);
      }
    }, delay);
  }

  function forget() {
    stopWatching();
    store((s) => s.removeItem(RUN_KEY));
    state.run = null;
    el.answer.hidden = true;
    resetAnswer();
    setStatus('');
    refresh();
  }

  async function submit(event) {
    event.preventDefault();
    const prompt = el.prompt.value.trim();
    if (el.go.disabled || !prompt) return;
    const challengeId = state.challenge.id;
    // Reuse the key when the same request is retried after a lost response.
    const same = state.pending && state.pending.challengeId === challengeId && state.pending.prompt === prompt;
    const key = same ? state.pending.key : uuid();
    state.pending = { challengeId, prompt, key };
    state.busy = true;
    stopWatching();
    state.run = null;
    resetAnswer();
    el.answer.hidden = true;
    setStatus('送信中…');
    refresh();
    try {
      const run = await api('/api/runs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
        body: JSON.stringify({ lanes: [{ challengeId, prompt }] }),
      });
      state.pending = null;
      state.busy = false;
      store((s) => s.setItem(RUN_KEY, run.id));
      apply(run);
      if (ACTIVE.has(run.state)) watch(run.id);
    } catch (error) {
      state.busy = false;
      if (error.status) state.pending = null;
      setStatus(error.status ? error.message : '送信できませんでした。通信を確認して、もう一度押してください。');
      refresh();
    }
  }

  async function cancel() {
    const run = state.run;
    if (!run || !ACTIVE.has(run.state)) return;
    el.cancel.disabled = true;
    try {
      apply(await api(`/api/runs/${run.id}`, { method: 'DELETE' }));
    } catch (error) {
      setStatus(error.message || '取り消せませんでした。');
    } finally {
      el.cancel.disabled = false;
      if (!el.cancel.hidden) el.cancel.focus(); else el.prompt.focus();
    }
  }

  async function togglePublish() {
    const run = state.run;
    if (!run) return;
    el.publish.disabled = true;
    try {
      const next = await api(`/api/runs/${run.id}/publish`, { method: run.published ? 'DELETE' : 'POST' });
      state.run = next;
      showShare();
      loadBoard();
    } catch (error) {
      el.shareNote.textContent = error.message;
    } finally {
      el.publish.disabled = false;
      el.publish.focus();
    }
  }

  // ---------- leaderboard ----------
  async function loadBoard() {
    try {
      const { entries = [] } = await api('/api/leaderboard');
      el.entries.textContent = '';
      for (const entry of entries) {
        const lane = entry.lanes?.[0];
        if (!lane) continue;
        const li = document.createElement('li');
        const rank = document.createElement('span');
        rank.className = 'rank';
        rank.textContent = `${entry.rank}.`;
        const q = document.createElement('span');
        q.className = 'q';
        q.textContent = lane.prompt;
        const meta = document.createElement('span');
        meta.className = 'meta';
        const date = new Date(entry.createdAt);
        meta.textContent = `「${lane.phrase}」 ${entry.score}点`
          + (Number.isNaN(date.getTime()) ? '' : ` · ${date.toLocaleDateString('ja-JP')}`);
        li.append(rank, q, meta);
        el.entries.append(li);
      }
      el.boardEmpty.hidden = el.entries.children.length > 0;
    } catch {
      el.boardEmpty.textContent = 'ランキングを読み込めませんでした。';
      el.boardEmpty.hidden = false;
    }
  }

  // ---------- init ----------
  async function init() {
    for (const k of OLD_KEYS) store((s) => s.removeItem(k));
    el.form.addEventListener('submit', submit);
    el.prompt.addEventListener('input', () => {
      if (!active() && state.run && !ACTIVE.has(state.run.state)) setStatus('');
      refresh();
    });
    el.prompt.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) el.form.requestSubmit();
    });
    el.shuffle.addEventListener('click', () => {
      showChallenge(randomChallenge());
      if (!el.prompt.value) el.prompt.focus();
    });
    el.cancel.addEventListener('click', cancel);
    el.publish.addEventListener('click', togglePublish);
    el.tryExample.addEventListener('click', () => {
      const c = state.challenges.find((x) => x.phrase === EXAMPLE.phrase);
      if (c) showChallenge(c);
      el.prompt.value = EXAMPLE.prompt;
      refresh();
      el.prompt.focus();
    });
    reduceMotion.addEventListener?.('change', () => { if (reveal.target) setAnswer(reveal.target, reveal.settled); });

    showRecent();
    loadBoard();
    try {
      const data = await api('/api/challenges');
      state.challenges = Array.isArray(data.challenges) ? data.challenges : [];
      if (data.rules) state.rules = { ...state.rules, ...data.rules };
      el.prompt.maxLength = state.rules.maxPromptChars;
    } catch {
      el.ending.textContent = 'お題を読み込めませんでした。';
      setStatus('ページを再読み込みしてください。');
      return;
    }
    // The example button only makes sense when its ending is in the pool; otherwise the line stays as plain text.
    el.tryExample.hidden = !state.challenges.some((c) => c.phrase === EXAMPLE.phrase);

    const saved = store((s) => s.getItem(RUN_KEY));
    if (saved) {
      try {
        const run = await api(`/api/runs/${saved}`);
        if (run.lanes?.length === 1) {
          el.prompt.value = run.lanes[0].prompt;
          apply(run);
          if (ACTIVE.has(run.state)) watch(run.id);
          return;
        }
      } catch { /* expired or unreachable: start fresh */ }
      store((s) => s.removeItem(RUN_KEY));
    }
    if (state.challenges.length) showChallenge(randomChallenge());
  }

  init();
})();
