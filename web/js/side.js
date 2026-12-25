// Everything beside the round: today's totals, the ranking, 自分の記録, and taking a hit off the ranking.
import { num, resultOf, ago, api } from './util.js';
import { el, state } from './dom.js';
import { KEEP_KEYS, readMine, writeMine, keyFor, forgetKey } from './storage.js';
import { openButton, openEntry, openMine } from './detail.js';

// The ranking line can arrive after the answer was scrolled to its last words and takes height from the answer
// box, so a reader who was at the end is kept there.
export function paintEntry(run) {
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

export function record(run) {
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

export function showMine() {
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

async function loadToday() {
  try {
    const { plays = 0, best = 0 } = await api('/api/today');
    el.todaySummary.textContent = `プレイ ${num(plays)}回・最高 ${num(best)}点`;
    el.today.hidden = false;
  } catch { el.today.hidden = true; }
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

export const refreshSide = () => { loadBoard(); loadToday(); };
