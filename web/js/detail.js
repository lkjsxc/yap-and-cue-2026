// The dialog with a past round, opened from the ranking or 自分の記録.
import { num, ago, api } from './util.js';
import { el, state } from './dom.js';
import { markAnswer, showCue } from './mark.js';

// A row is one button that opens the round; its 消す link sits outside it, so the two never nest.
export function openButton(parts, onOpen) {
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

export function openEntry(entry, rank) {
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

export function openMine(r) {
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
