// Paints the streamed answer, its token count and the verdict.
import { TERMINAL, num, active, resultOf } from './util.js';
import { el, state, setStatus } from './dom.js';
import { markAnswer, showCue } from './mark.js';
import { paintEntry } from './side.js';

export function paintStatus(run, previous) {
  if (run.state === 'queued') {
    const n = Number(run.queuePosition) || 0;
    setStatus(...(n > 0 ? ['順番待ち：あと', { strong: `${n}人` }, '。待つ間も質問を直せます。'] : ['まもなく始まります。']));
  } else if (active(run)) {
    if (previous?.state !== run.state) setStatus('生成しています。終わるまで質問は変えられません。');
  } else if (!previous || active(previous)) {
    setStatus('');
  }
}

export function paintAnswer(run) {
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
export function placeAnswer(run, previous, follow) {
  const box = el.text;
  if (run.state === 'finished' && (!previous || active(previous)) && box.querySelector('mark')) {
    showCue(box, resultOf(run));
  } else if (follow) {
    box.scrollTop = box.scrollHeight;
  }
}

export function paintTokens(run) {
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

export function paintResult(run) {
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
