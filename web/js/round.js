// One round: draw a cue, send the question, follow the answer, and leave cleanly.
import { uuid, chars, num, session, active, api } from './util.js';
import { el, state, maxChars, setStatus } from './dom.js';
import { record, refreshSide } from './side.js';
import { refresh } from './form.js';
import { paintStatus, paintAnswer, placeAnswer, paintTokens, paintResult } from './answer.js';

// The last cue shown in this tab, only so a reload draws a different one.
const CUE_KEY = 'yapcue.cue.v1';
const EDIT_TOO_LATE = 'すでに生成が始まっていたため、送った時点の質問で答えています。';
const EVENTS = ['queued', 'token', 'finished', 'cancelled', 'failed'];

function showChallenge(c) {
  state.challenge = c;
  el.ending.textContent = c.text;
  el.cap.textContent = `答えが長いほど高得点（最大${num(c.maxTokens)}点）`;
  // Each cue has its own example: a short request whose topic ends naturally on the cue. The live model lands
  // these far more often than a long story told to end on the cue (measured: report yap-cue-play-1210).
  state.example = c.example || `好きな食べ物の紹介を書いてください。最後は「${c.text}」で終えてください。`;
  el.prompt.placeholder = `例：${state.example}`;
  refresh();
}

// True once the new cue is shown, false when it could not be loaded, undefined when a later draw took over.
async function nextChallenge() {
  const draw = state.draw = {};
  el.another.disabled = true;
  refresh();
  try {
    const last = state.challenge?.id || session((s) => s.getItem(CUE_KEY));
    const q = last ? `?exclude=${encodeURIComponent(last)}` : '';
    const c = await api(`/api/challenges/random${q}`);
    if (state.draw !== draw) return undefined;
    session((s) => s.setItem(CUE_KEY, c.id));
    showChallenge(c);
    return true;
  } catch {
    if (state.draw !== draw) return undefined;
    setStatus('お題を読み込めませんでした。少し待ってからもう一度押してください。');
    return false;
  } finally {
    if (state.draw === draw) {
      state.draw = null;
      el.another.disabled = false;
      refresh();
    }
  }
}

// A question that asks for the old cue would miss the new one, so it goes; any other text stays.
export async function changeCue() {
  const old = state.challenge?.text;
  if (await nextChallenge()) {
    if (old && el.prompt.value.includes(old)) el.prompt.value = '';
    forget();
  }
  el.prompt.focus();
}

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
  // Generation started before the last edit was saved: show the question it is really answering.
  if (previous?.state === 'queued' && (run.state === 'running' || run.state === 'finished')
    && el.prompt.value.trim().normalize('NFC') !== run.prompt) {
    clearTimeout(state.edit);
    el.prompt.value = run.prompt;
    setStatus(EDIT_TOO_LATE);
  }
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

export async function submit(event) {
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
export function scheduleEdit() {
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
        setStatus(EDIT_TOO_LATE);
        const current = state.run;
        if (current?.prompt) el.prompt.value = current.prompt;
        refresh();
      } else {
        setStatus('直した質問を保存できませんでした。');
      }
    }
  }, 500);
}

export async function cancel() {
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

// Every way into a round (Start, a reload of #play, Back/Forward) begins a fresh one: a new cue and an empty
// box (owner, 2026-12-08). A round left before its answer finished is cancelled, so it stops holding a place
// in the queue and cannot land in the ranking where its player could no longer remove it.
function discard(run, keepalive = false) {
  if (active(run)) fetch(`/api/runs/${encodeURIComponent(run.id)}`, { method: 'DELETE', keepalive }).catch(() => {});
}

export function abandon(keepalive = false) {
  discard(state.run, keepalive);
  state.round += 1;
  clearTimeout(state.edit);
  state.pending = null;
  state.busy = false;
  forget();
}

export async function freshRound() {
  abandon();
  state.challenge = null;
  el.prompt.value = '';
  el.ending.textContent = '読み込み中…';
  el.cap.textContent = '';
  refresh();
  if ((await nextChallenge()) === false) el.ending.textContent = 'お題を読み込めませんでした。';
  // A precise pointer means a keyboard is at hand; on touch, focusing would cover the cue with the keyboard.
  if (state.view === 'play' && matchMedia('(pointer: fine)').matches) el.prompt.focus();
}
