/* yap&cue browser client: a start page, then rounds of one ending, one prompt, one streamed answer. */
'use strict';
(() => {
  // The last cue shown in this tab, only so a reload draws a different one.
  const CUE_KEY = 'yapcue.cue.v1';
  const MINE_KEY = 'yapcue.mine.v1';
  // Earlier clients stored these. A reload now starts a fresh round (owner, 2026-12-08), so nothing restores runs.
  const OLD_KEYS = { session: ['yapcue.activeRun', 'yapcue.draft', 'yapcue.run.v2', 'yapcue.run.v3'], local: ['yapcue.recent.v1'] };
  const TERMINAL = new Set(['finished', 'cancelled', 'failed']);
  const EVENTS = ['queued', 'token', 'finished', 'cancelled', 'failed'];

  const $ = (id) => document.getElementById(id);
  const el = {
    home: $('home'), play: $('play'), start: $('start'), toHome: $('to-home'), toSide: $('to-side'),
    today: $('today'), ending: $('ending'), cap: $('cap'), next: $('next'),
    form: $('ask'), prompt: $('prompt'), count: $('count'), go: $('go'), cancel: $('cancel'), useExample: $('use-example'), status: $('status'),
    answer: $('answer'), tokens: $('tokens'), text: $('answer-text'),
    result: $('result'), verdict: $('verdict'), compare: $('compare'), tip: $('tip'), entry: $('entry'),
    retry: $('retry'), another: $('another'),
    mine: $('mine'), mineSummary: $('mine-summary'), mineList: $('mine-list'),
    entries: $('entries'), boardEmpty: $('board-empty'),
    detail: $('detail'), detailTitle: $('detail-title'), detailEnding: $('detail-ending'), detailVerdict: $('detail-verdict'),
    detailPrompt: $('detail-prompt'), detailAnswer: $('detail-answer'),
  };

  // board: entry ids currently listed, or null before the first load. round: bumped whenever a round is left,
  // so replies that arrive afterwards (a submit, a poll, an edit) are dropped instead of painting a new round.
  // detail: bumped on every open, so a slow load for an earlier record never fills the one now shown.
  const state = { view: null, round: 0, challenge: null, example: '', run: null, pending: null, stream: null, poll: 0, busy: false, edit: 0, removed: false, board: null, detail: 0 };
  // Removal keys of this browser's ranked hits, newest first. A reload starts a fresh round, so the key lives with
  // the local record and the hit can still be taken down later. 20 matches the board's length.
  const KEEP_KEYS = 20;

  // ---------- helpers ----------
  const uuid = () => (crypto.randomUUID ? crypto.randomUUID()
    : '10000000-1000-4000-8000-100000000000'.replace(/[018]/g, (c) =>
      (c ^ (crypto.getRandomValues(new Uint8Array(1))[0] & (15 >> (c / 4)))).toString(16)));
  const chars = (s) => [...s].length;
  const num = (n) => Number(n || 0).toLocaleString('ja-JP');
  const session = (fn) => { try { return fn(sessionStorage); } catch { return null; } };
  const active = (run) => Boolean(run) && !TERMINAL.has(run.state);
  // hit: ends with the cue. near (惜しい): the cue appears earlier but not at the end. miss: nowhere.
  const resultOf = (run) => run.result || (run.hit ? 'hit' : 'miss');
  const maxChars = () => state.challenge?.maxPromptChars || 200;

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

  const ago = (iso) => {
    const t = Date.parse(iso);
    if (Number.isNaN(t)) return '';
    const s = Math.max(0, (Date.now() - t) / 1000);
    if (s < 60) return 'たった今';
    if (s < 3600) return `${Math.floor(s / 60)}分前`;
    if (s < 86400) return `${Math.floor(s / 3600)}時間前`;
    return `${Math.floor(s / 86400)}日前`;
  };

  function setStatus(...parts) {
    el.status.textContent = '';
    for (const p of parts) {
      if (typeof p === 'string') el.status.append(p);
      else { const b = document.createElement('strong'); b.textContent = p.strong; el.status.append(b); }
    }
  }

  // ---------- ending ----------
  function showChallenge(c) {
    state.challenge = c;
    el.ending.textContent = c.text;
    el.cap.textContent = `答えが長いほど高得点（最大${num(c.maxTokens)}点）`;
    // Each cue has its own example: a short request whose topic ends naturally on the cue. The live model lands
    // these far more often than a long story told to end on the cue (measured: report yap-cue-play-1210).
    state.example = c.example || `好きな食べ物の紹介を5文で書いてください。最後は「${c.text}」で終えてください。`;
    el.prompt.placeholder = `例：${state.example}`;
    refresh();
  }

  async function nextChallenge() {
    el.next.disabled = true;
    el.another.disabled = true;
    try {
      const last = state.challenge?.id || session((s) => s.getItem(CUE_KEY));
      const q = last ? `?exclude=${encodeURIComponent(last)}` : '';
      const c = await api(`/api/challenges/random${q}`);
      session((s) => s.setItem(CUE_KEY, c.id));
      showChallenge(c);
      return true;
    } catch {
      setStatus('お題を読み込めませんでした。少し待ってからもう一度押してください。');
      return false;
    } finally {
      el.another.disabled = false;
      refresh();
    }
  }

  // A question that asks for the old cue would miss the new one, so it goes; any other text stays.
  async function changeCue() {
    const old = state.challenge?.text;
    if (await nextChallenge()) {
      if (old && el.prompt.value.includes(old)) el.prompt.value = '';
      forget();
    }
    el.prompt.focus();
  }

  // ---------- form state ----------
  // The question box grows with its text. CSS field-sizing does it where supported; elsewhere set the height here.
  const growsByItself = CSS.supports('field-sizing', 'content');
  function fitPrompt() {
    if (growsByItself) return;
    el.prompt.style.height = 'auto';
    el.prompt.style.height = `${el.prompt.scrollHeight + el.prompt.offsetHeight - el.prompt.clientHeight}px`;
  }

  function refresh() {
    const n = chars(el.prompt.value.trim());
    const max = maxChars();
    // Over the limit the text stays, so a pasted question never loses its end without a word.
    el.count.textContent = n > max ? `${n}/${max}　あと${n - max}文字減らしてください` : `${n}/${max}`;
    el.count.classList.toggle('over', n > max);
    fitPrompt();
    const run = state.run;
    const queued = run?.state === 'queued';
    const generating = active(run) && !queued;
    // While queued the prompt stays editable and is saved to the waiting run; once generation starts it is fixed.
    el.prompt.disabled = state.busy || generating;
    el.go.hidden = queued;
    el.go.disabled = state.busy || active(run) || !state.challenge || n === 0 || n > max;
    el.go.textContent = state.busy ? '送信中…' : generating ? '生成中…' : '送る';
    el.cancel.hidden = !active(run);
    el.useExample.hidden = !state.challenge || state.busy || active(run) || el.prompt.value !== '';
    el.next.disabled = state.busy || active(run);
  }

  // ---------- answer ----------
  // Fills a box with a finished answer and marks the cue: the last words for a hit, the spot mid-answer for 惜しい.
  function markAnswer(box, answer, ending, result) {
    box.textContent = '';
    if (result === 'hit') {
      const body = answer.trimEnd();
      const cut = [...body].length - chars(ending);
      const head = [...body].slice(0, Math.max(0, cut)).join('');
      const mark = document.createElement('mark');
      mark.textContent = [...body].slice(Math.max(0, cut)).join('');
      box.append(head, mark, answer.slice(body.length));
    } else if (result === 'near' && ending && answer.lastIndexOf(ending) !== -1) {
      // The server matched after NFKC; mark the last raw occurrence when the raw text has one, else show it plain.
      const at = answer.lastIndexOf(ending);
      const mark = document.createElement('mark');
      mark.className = 'near';
      mark.textContent = ending;
      box.append(answer.slice(0, at), mark, answer.slice(at + ending.length));
    } else {
      box.textContent = answer;
    }
  }

  // Lands on the marked cue, or on the last words when nothing is marked.
  function showCue(box, result) {
    const mark = box.querySelector('mark');
    box.scrollTop = result === 'near' && mark ? Math.max(0, mark.offsetTop - box.clientHeight / 2) : box.scrollHeight;
  }

  function paintAnswer(run) {
    const answer = run.answer || '';
    el.text.textContent = '';
    el.text.classList.toggle('waiting', active(run) && !answer);
    if (run.state === 'queued') {
      el.text.textContent = '順番が来ると、ここに答えが表示されます。';
    } else if (active(run) && !answer) {
      el.text.textContent = '答えを考えています…';
    } else if (run.state === 'finished') {
      markAnswer(el.text, answer, run.ending || state.challenge?.text || '', resultOf(run));
    } else {
      el.text.textContent = answer;
    }
    // A run cancelled or failed before its first token has no answer to show, only the verdict line.
    el.text.hidden = !answer && (run.state === 'cancelled' || run.state === 'failed');
    el.text.classList.toggle('live', active(run) && run.state !== 'queued' && Boolean(answer));
  }

  // Runs after the result is painted: the result takes height from the answer box, so scroll last.
  function placeAnswer(run, previous, follow) {
    const box = el.text;
    if (run.state === 'finished' && (!previous || active(previous)) && box.querySelector('mark')) {
      showCue(box, resultOf(run));
    } else if (follow) {
      box.scrollTop = box.scrollHeight;
    }
  }

  function paintTokens(run) {
    const cap = state.challenge?.maxTokens;
    el.tokens.textContent = '';
    if (!run.tokens && run.state !== 'finished') return;
    const b = document.createElement('b');
    b.textContent = num(run.tokens);
    el.tokens.append(b, ' トークン');
    const of = document.createElement('span');
    of.className = 'of';
    // Live: how far toward the cap. Done: the verdict, so a long answer never hides the score below the fold.
    if (cap && active(run)) of.textContent = ` / ${num(cap)}`;
    if (of.textContent) el.tokens.append(of);
  }

  function paintResult(run) {
    const done = TERMINAL.has(run.state);
    el.result.hidden = !done;
    if (!done) return;
    el.verdict.className = 'verdict';
    el.compare.hidden = true;
    el.compare.textContent = '';
    const result = run.state === 'finished' ? resultOf(run) : null;
    // One line on what to try next: aim better after a miss, risk a longer answer after a hit.
    el.tip.textContent = { hit: '次は、もっと長い答えをねらってみましょう。', miss: 'お題で自然に終わる話題だと、当たりやすくなります。' }[result] || '';
    el.tip.hidden = !el.tip.textContent;
    el.tip.classList.toggle('longer', result === 'hit');
    // The filled button is the likely next step: a new cue after a hit, another try otherwise.
    el.retry.classList.toggle('quiet', result === 'hit');
    el.another.classList.toggle('quiet', result !== 'hit');
    if (result === 'hit') {
      el.verdict.classList.add('hit');
      el.verdict.textContent = `的中　+${num(run.score)}点`;
    } else if (result) {
      el.verdict.classList.add(result);
      el.verdict.textContent = result === 'near' ? `惜しい　+${num(run.score)}点` : 'はずれ　0点';
      // The cue is on screen above, so one line with the actual ending is enough to see how close it came.
      const tail = run.tail ?? [...(run.answer || '').trimEnd()].slice(-8).join('');
      const b = document.createElement('b');
      b.textContent = tail ? `「…${tail}」` : '（空）';
      el.compare.append(result === 'near' ? 'お題は途中にありましたが、最後は' : 'お題は含まれず、最後は', b, 'でした。');
      el.compare.hidden = false;
    } else if (run.state === 'cancelled') {
      el.verdict.classList.add('off');
      el.verdict.textContent = '取り消しました。';
    } else {
      el.verdict.classList.add('off');
      el.verdict.textContent = run.error || '生成が止まりました。もう一度送ってください。';
    }
    paintEntry(run);
  }

  // The ranking line can arrive after the answer was scrolled to its last words and takes height from the answer
  // box, so a reader who was at the end is kept there.
  function paintEntry(run) {
    const box = el.text;
    const atEnd = box.scrollTop + box.clientHeight >= box.scrollHeight - 2;
    writeEntry(run);
    if (atEnd) box.scrollTop = box.scrollHeight;
  }

  function writeEntry(run) {
    el.entry.textContent = '';
    // Only a hit with a removal key has a ranking row this browser may take down.
    const has = run.state === 'finished' && resultOf(run) === 'hit' && run.entryId && run.removalKey;
    el.entry.hidden = !has;
    if (!has) return;
    if (state.removed) { el.entry.textContent = 'ランキングから消しました。'; return; }
    const at = state.board ? state.board.indexOf(run.entryId) : -1;
    // Outside the top 20, or beaten by the same question: the ranking's own note gives the rule, and 自分の記録 keeps
    // the 消す link. One line here, so the buttons stay on a small screen.
    if (state.board && at < 0) { el.entry.textContent = '今のランキングには表示されていません。'; return; }
    el.entry.append(state.board ? `ランキングの${at + 1}位に載りました。` : 'ランキングに載りました。');
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'text-button';
    b.textContent = '載せたくない場合は消す';
    b.addEventListener('click', async () => {
      const error = await removeEntry(run.entryId, run.removalKey, b);
      if (error) el.entry.append(` ${error}`);
      else el.retry.focus();
    });
    el.entry.append(b);
  }

  // Takes one of this browser's hits off the ranking. Returns an error message, or nothing when it is gone.
  async function removeEntry(entryId, removalKey, button) {
    button.disabled = true;
    try {
      await api(`/api/leaderboard/${encodeURIComponent(entryId)}`, {
        method: 'DELETE', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ removalKey }),
      });
    } catch (error) {
      // 404: already removed (say, from another tab), so the key is spent either way.
      if (error.status !== 404) { button.disabled = false; return error.message; }
    }
    forgetKey(entryId);
    if (state.run?.entryId === entryId) { state.removed = true; paintEntry(state.run); }
    showMine();
    loadBoard();
  }

  function paintStatus(run, previous) {
    if (run.state === 'queued') {
      const n = Number(run.queuePosition) || 0;
      setStatus(...(n > 0 ? ['順番待ち：あと', { strong: `${n}人` }, '。待つ間も質問を直せます。'] : ['まもなく始まります。']));
    } else if (active(run)) {
      if (previous?.state !== run.state) setStatus('生成しています。終わるまで質問は変えられません。');
    } else if (!previous || active(previous)) {
      setStatus('');
    }
  }

  // ---------- run lifecycle ----------
  function apply(run, round = state.round) {
    if (!run || typeof run.id !== 'string' || round !== state.round) return;
    const previous = state.run?.id === run.id ? state.run : null;
    if (!previous) state.removed = false;
    // A board loaded before this run finished cannot list it yet; wait for the reload that follows.
    if (!active(run) && (!previous || active(previous))) state.board = null;
    state.run = run;
    el.answer.hidden = false;
    // Follow the stream unless the reader has scrolled up inside the answer to reread.
    const box = el.text;
    const follow = !previous || box.scrollTop + box.clientHeight >= box.scrollHeight - 32;
    paintStatus(run, previous);
    paintAnswer(run);
    paintTokens(run);
    paintResult(run);
    placeAnswer(run, previous, follow);
    // Play fits one screen on most phones; on a very short one, bring the answer up when it starts.
    if (active(run) && run.state !== 'queued' && previous?.state !== run.state
      && el.answer.getBoundingClientRect().bottom > innerHeight) {
      el.answer.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    }
    if (!active(run)) {
      stopWatching();
      record(run);
      if (previous && active(previous)) {
        refreshSide();
      }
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
    const es = new EventSource(`/api/runs/${encodeURIComponent(id)}/events`);
    state.stream = es;
    const onFrame = (event) => { try { apply(JSON.parse(event.data)); } catch { /* skip a malformed frame */ } };
    for (const name of EVENTS) es.addEventListener(name, onFrame);
    es.onerror = () => {
      if (state.stream !== es) return;
      es.close();
      state.stream = null;
      if (active(state.run)) pollSoon(id);
    };
  }

  function pollSoon(id) {
    clearTimeout(state.poll);
    const delay = state.run?.state === 'queued' ? 1000 : 250;
    state.poll = setTimeout(async () => {
      const round = state.round;
      try {
        const run = await api(`/api/runs/${encodeURIComponent(id)}`);
        if (round !== state.round) return;
        apply(run);
        if (active(run)) pollSoon(id);
      } catch (error) {
        if (error.status === 404) return forget();
        // Keep the answer on screen; say the connection wobbled and keep trying.
        setStatus('接続が不安定です。つなぎ直しています…');
        state.poll = setTimeout(() => pollSoon(id), 1500);
      }
    }, delay);
  }

  function forget() {
    stopWatching();
    state.run = null;
    el.answer.hidden = true;
    setStatus('');
    refresh();
  }

  async function submit(event) {
    event.preventDefault();
    const prompt = el.prompt.value.trim();
    if (el.go.disabled || el.go.hidden || !prompt) return;
    const challengeId = state.challenge.id;
    // Reuse the key when the same request is retried after a lost response.
    const same = state.pending && state.pending.challengeId === challengeId && state.pending.prompt === prompt;
    const key = same ? state.pending.key : uuid();
    state.pending = { challengeId, prompt, key };
    state.busy = true;
    stopWatching();
    state.run = null;
    el.answer.hidden = true;
    setStatus('送信しています…');
    refresh();
    const round = state.round;
    try {
      const run = await api('/api/runs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
        body: JSON.stringify({ challengeId, prompt }),
      });
      if (round !== state.round) return void discard(run);
      state.pending = null;
      state.busy = false;
      apply(run);
      if (active(run)) watch(run.id);
    } catch (error) {
      if (round !== state.round) return;
      state.busy = false;
      if (error.status) state.pending = null;
      setStatus(error.status ? error.message : '送れませんでした。通信を確かめて、もう一度押してください。');
      refresh();
    }
  }

  // Edits made while waiting go to the queued run, so the newest wording is what the model reads.
  function scheduleEdit() {
    clearTimeout(state.edit);
    const run = state.run;
    if (run?.state !== 'queued') return;
    const round = state.round;
    state.edit = setTimeout(async () => {
      const prompt = el.prompt.value.trim();
      if (!prompt || chars(prompt) > maxChars() || state.run?.id !== run.id || state.run.state !== 'queued') return;
      try {
        apply(await api(`/api/runs/${encodeURIComponent(run.id)}`, {
          method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt }),
        }), round);
      } catch (error) {
        if (round !== state.round) return;
        if (error.status === 409) {
          setStatus('すでに生成が始まっていたため、送った時点の質問で答えています。');
          const current = state.run;
          if (current?.prompt) el.prompt.value = current.prompt;
          refresh();
        } else {
          setStatus('直した質問を保存できませんでした。');
        }
      }
    }, 500);
  }

  async function cancel() {
    const run = state.run;
    if (!active(run)) return;
    el.cancel.disabled = true;
    const round = state.round;
    try {
      apply(await api(`/api/runs/${encodeURIComponent(run.id)}`, { method: 'DELETE' }), round);
    } catch (error) {
      setStatus(error.message || '取り消せませんでした。');
    } finally {
      el.cancel.disabled = false;
      el.prompt.focus();
    }
  }

  // ---------- views: the start page at /, a round at #play ----------
  // Every way into a round (Start, a reload of #play, Back/Forward) begins a fresh one: a new cue and an empty
  // box (owner, 2026-12-08). A round left before its answer finished is cancelled, so it stops holding a place
  // in the queue and cannot land in the ranking where its player could no longer remove it.
  function discard(run, keepalive = false) {
    if (active(run)) fetch(`/api/runs/${encodeURIComponent(run.id)}`, { method: 'DELETE', keepalive }).catch(() => {});
  }

  function abandon(keepalive = false) {
    discard(state.run, keepalive);
    state.round += 1;
    clearTimeout(state.edit);
    state.pending = null;
    state.busy = false;
    forget();
  }

  async function freshRound() {
    abandon();
    state.challenge = null;
    el.prompt.value = '';
    el.ending.textContent = '読み込み中…';
    el.cap.textContent = '';
    refresh();
    if (!(await nextChallenge())) el.ending.textContent = 'お題を読み込めませんでした。';
    // A precise pointer means a keyboard is at hand; on touch, focusing would cover the cue with the keyboard.
    if (state.view === 'play' && matchMedia('(pointer: fine)').matches) el.prompt.focus();
  }

  function route() {
    const view = location.hash === '#play' ? 'play' : 'home';
    if (view === state.view) return;
    // An open record belongs to the page being left.
    if (el.detail.open) { el.detail.returnTo = null; el.detail.close(); }
    const from = state.view;
    state.view = view;
    el.home.hidden = view !== 'home';
    el.play.hidden = view !== 'play';
    document.title = view === 'play' ? 'yap&cue - プレイ中' : 'yap&cue';
    scrollTo(0, 0);
    if (view === 'play') freshRound();
    else {
      abandon();
      // Coming back from a round, keep keyboard users on the page's one action.
      if (from === 'play') el.start.focus({ preventScroll: true });
    }
  }

  function go(hash) {
    history.pushState(null, '', hash || location.pathname + location.search);
    route();
  }

  // ---------- my record (this browser only; nothing is sent) ----------
  function readMine() {
    try {
      const m = JSON.parse(localStorage.getItem(MINE_KEY) || 'null');
      if (m && Array.isArray(m.recent)) {
        const keys = Array.isArray(m.keys) ? m.keys.filter((k) => typeof k?.entryId === 'string' && typeof k.removalKey === 'string') : [];
        return { plays: m.plays | 0, hits: m.hits | 0, best: m.best | 0, recent: m.recent.slice(0, 5), keys: keys.slice(0, KEEP_KEYS) };
      }
    } catch { /* unreadable: start over */ }
    return { plays: 0, hits: 0, best: 0, recent: [], keys: [] };
  }

  const writeMine = (m) => { try { localStorage.setItem(MINE_KEY, JSON.stringify(m)); } catch { /* storage unavailable */ } };
  const keyFor = (entryId) => entryId && readMine().keys.find((k) => k.entryId === entryId)?.removalKey;

  function forgetKey(entryId) {
    const m = readMine();
    m.keys = m.keys.filter((k) => k.entryId !== entryId);
    for (const r of m.recent) if (r.entryId === entryId) r.removed = true;
    writeMine(m);
  }

  // A small 消す button for a hit this browser holds the key to; only the key's holder may remove an entry.
  function removeButton(entryId, label) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'text-button';
    b.textContent = label;
    b.addEventListener('click', async () => {
      const error = await removeEntry(entryId, keyFor(entryId), b);
      if (error) b.after(` ${error}`);
    });
    return b;
  }

  function record(run) {
    // A play is a finished answer; cancelled or failed runs never reached a verdict.
    if (run.state !== 'finished') return;
    const m = readMine();
    if (m.recent.some((r) => r.id === run.id)) return;
    const result = resultOf(run);
    const score = result === 'miss' ? 0 : Number(run.score) || 0;
    m.plays += 1;
    if (result === 'hit') m.hits += 1;
    m.best = Math.max(m.best, score);
    // The answer is kept with the record so it opens after the server has pruned an unranked round (about 2 days).
    m.recent.unshift({ id: run.id, ending: run.ending || state.challenge?.text || '', prompt: run.prompt || '', hit: result === 'hit', result, score,
      entryId: run.entryId || null, answer: run.answer || '', tokens: Number(run.tokens) || 0, at: run.finishedAt || null });
    m.recent = m.recent.slice(0, 5);
    if (run.entryId && run.removalKey) m.keys = [{ entryId: run.entryId, removalKey: run.removalKey }, ...m.keys].slice(0, KEEP_KEYS);
    writeMine(m);
    showMine();
  }

  function showMine() {
    const m = readMine();
    // Nothing to show before the first finished play in this browser.
    el.mine.hidden = m.plays === 0;
    if (!m.plays) return;
    el.mineSummary.textContent = `最高 ${num(m.best)}点・的中率 ${Math.round((m.hits / m.plays) * 100)}%（${num(m.hits)}/${num(m.plays)}回）`;
    el.mineList.textContent = '';
    for (const r of m.recent) {
      const li = document.createElement('li');
      const ending = document.createElement('span');
      ending.textContent = r.ending;
      const score = document.createElement('span');
      const result = r.result || (r.hit ? 'hit' : 'miss');
      score.className = `score ${result}`;
      score.textContent = { hit: `${num(r.score)}点`, near: `惜しい ${num(r.score)}点`, miss: 'はずれ' }[result];
      const q = document.createElement('span');
      q.className = 'q';
      q.textContent = r.prompt;
      li.append(openButton([ending, score, q], openMine(r)));
      if (r.entryId && (r.removed || keyFor(r.entryId))) {
        const own = document.createElement('span');
        own.className = 'own';
        if (r.removed) own.textContent = 'ランキングから消しました';
        else own.append('ランキングに載っています', removeButton(r.entryId, '消す'));
        li.append(own);
      }
      el.mineList.append(li);
    }
  }

  // ---------- a past round, opened from the ranking or my record ----------
  // A row is one button that opens the round; its 消す link sits outside it, so the two never nest.
  function openButton(parts, onOpen) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'row';
    b.append(...parts);
    b.addEventListener('click', () => onOpen(b));
    return b;
  }

  // The verdict line: what it scored, how long it was, and when.
  function verdictLine(result, score, tokens, at) {
    const parts = [{ hit: `的中　+${num(score)}点`, near: `惜しい　+${num(score)}点`, miss: 'はずれ　0点' }[result]];
    if (tokens) parts.push(`${num(tokens)}トークン`);
    if (at && ago(at)) parts.push(ago(at));
    return parts.join('・');
  }

  // Shows what the row already knows at once; the answer follows from `load`, or a plain line says why it cannot.
  async function openDetail(opener, { title, ending, prompt, result, score, tokens, at }, load) {
    if (typeof el.detail.showModal !== 'function') return;
    const seq = ++state.detail;
    el.detailTitle.textContent = title;
    el.detailEnding.textContent = ending;
    el.detailVerdict.className = `detail-verdict ${result}`;
    el.detailVerdict.textContent = verdictLine(result, score, tokens, at);
    el.detailPrompt.textContent = prompt;
    const box = el.detailAnswer;
    box.classList.add('waiting');
    box.textContent = '読み込み中…';
    el.detail.returnTo = opener;
    if (!el.detail.open) el.detail.showModal();
    const got = await load();
    if (seq !== state.detail || !el.detail.open) return;
    if (typeof got === 'string') { box.textContent = got; return; }
    box.classList.remove('waiting');
    el.detailVerdict.textContent = verdictLine(result, score, got.tokens || tokens, at || got.at);
    markAnswer(box, got.answer, ending, result);
    showCue(box, result);
  }

  function openEntry(entry, rank) {
    return (opener) => openDetail(opener, { title: `ランキング ${rank}位`, ending: entry.ending, prompt: entry.prompt,
      result: 'hit', score: entry.score, tokens: 0, at: entry.createdAt }, async () => {
      try {
        const got = await api(`/api/leaderboard/${encodeURIComponent(entry.id)}`);
        return { answer: got.answer || '', tokens: got.tokens };
      } catch (error) {
        return error.status === 404 ? 'この記録はランキングから消されたため、答えは表示できません。' : '答えを読み込めませんでした。少し待ってからもう一度開いてください。';
      }
    });
  }

  function openMine(r) {
    const result = r.result || (r.hit ? 'hit' : 'miss');
    return (opener) => openDetail(opener, { title: '自分の記録', ending: r.ending, prompt: r.prompt, result,
      score: r.score, tokens: r.tokens, at: r.at }, async () => {
      if (typeof r.answer === 'string') return { answer: r.answer, tokens: r.tokens };
      // Records made before answers were kept here: the server still has ranked rounds and recent unranked ones.
      try {
        const run = await api(`/api/runs/${encodeURIComponent(r.id)}`);
        return { answer: run.answer || '', tokens: run.tokens, at: run.finishedAt };
      } catch (error) {
        if (error.status !== 404) return '答えを読み込めませんでした。少し待ってからもう一度開いてください。';
        if (r.removed) return 'ランキングから消した回なので、答えはもう残っていません。';
        return 'この回の答えはもう残っていません。ランキングに載らなかった回の答えは、約2日でサーバーから消えます。';
      }
    });
  }

  // ---------- everyone ----------
  async function loadToday() {
    try {
      const { plays = 0, best = 0 } = await api('/api/today');
      el.today.textContent = `今日のプレイ ${num(plays)}回・最高 ${num(best)}点`;
    } catch { el.today.textContent = ''; }
  }

  async function loadBoard() {
    try {
      const { entries = [] } = await api('/api/leaderboard');
      state.board = entries.slice(0, 20).map((entry) => entry.id);
      if (state.run && !state.removed) paintEntry(state.run);
      el.entries.textContent = '';
      entries.slice(0, 20).forEach((entry, i) => {
        const li = document.createElement('li');
        const rank = document.createElement('span');
        rank.className = 'rank';
        rank.textContent = `${i + 1}`;
        const ending = document.createElement('span');
        ending.className = 'top';
        ending.textContent = entry.ending;
        const score = document.createElement('span');
        score.className = 'score';
        score.textContent = `${num(entry.score)}点`;
        const q = document.createElement('span');
        q.className = 'q';
        q.textContent = entry.prompt;
        const meta = document.createElement('span');
        meta.className = 'meta';
        meta.textContent = ago(entry.createdAt);
        if (keyFor(entry.id)) {
          li.classList.add('own');
          meta.append('・自分の記録', removeButton(entry.id, '消す'));
        }
        li.append(openButton([rank, ending, score, q], openEntry(entry, i + 1)), meta);
        el.entries.append(li);
      });
      el.boardEmpty.textContent = 'まだ誰も的中していません。最初の1件になれます。';
      el.boardEmpty.hidden = el.entries.children.length > 0;
    } catch {
      el.boardEmpty.textContent = 'ランキングを読み込めませんでした。';
      el.boardEmpty.hidden = false;
    }
  }

  const refreshSide = () => { loadBoard(); loadToday(); };

  // ---------- init ----------
  function init() {
    for (const k of OLD_KEYS.session) session((s) => s.removeItem(k));
    for (const k of OLD_KEYS.local) { try { localStorage.removeItem(k); } catch { /* storage unavailable */ } }
    el.form.addEventListener('submit', submit);
    el.prompt.addEventListener('input', () => { refresh(); scheduleEdit(); });
    el.prompt.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) el.form.requestSubmit();
    });
    el.next.addEventListener('click', changeCue);
    el.another.addEventListener('click', changeCue);
    el.useExample.addEventListener('click', () => {
      el.prompt.value = state.example;
      refresh();
      el.go.focus();
    });
    el.retry.addEventListener('click', () => {
      el.prompt.focus();
      el.prompt.scrollIntoView({ block: 'nearest' });
    });
    el.cancel.addEventListener('click', cancel);
    // A click on the dim backdrop (the dialog itself; its content sits in an inner box) closes the record, as 閉じる and Esc do.
    el.detail.addEventListener('click', (e) => { if (e.target === el.detail) el.detail.close(); });
    el.detail.addEventListener('close', () => { state.detail += 1; el.detail.returnTo?.focus({ preventScroll: true }); });
    el.start.addEventListener('click', (e) => { e.preventDefault(); go('#play'); });
    el.toHome.addEventListener('click', (e) => { e.preventDefault(); go(''); });
    el.toSide.addEventListener('click', () => $('side').scrollIntoView({ block: 'start' }));
    addEventListener('popstate', route);
    addEventListener('hashchange', route);
    addEventListener('pagehide', () => abandon(true));
    // Restored from the back-forward cache: the round there was cancelled on the way out, so start over.
    addEventListener('pageshow', (e) => { if (e.persisted) { state.view = null; route(); } });

    showMine();
    refreshSide();
    // Relative times in the ranking go stale while the page sits open.
    setInterval(() => { if (!document.hidden) refreshSide(); }, 60000);

    // Every view starts at its top; the browser's own scroll memory would open a round on the ranking.
    history.scrollRestoration = 'manual';
    // Browsers may refill a form on reload; a round never starts with the previous round's text.
    el.prompt.value = '';
    route();
  }

  init();
})();
