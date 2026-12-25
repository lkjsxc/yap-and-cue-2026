// 自分の記録: this browser's own record. It stays in localStorage; nothing here is sent.

const MINE_KEY = 'yapcue.mine.v1';
// Removal keys of this browser's ranked hits, newest first. A reload starts a fresh round, so the key lives with
// the local record and the hit can still be taken down later. 20 matches the board's length.
export const KEEP_KEYS = 20;

export function readMine() {
  try {
    const m = JSON.parse(localStorage.getItem(MINE_KEY) || 'null');
    if (m && Array.isArray(m.recent)) {
      const keys = Array.isArray(m.keys) ? m.keys.filter((k) => typeof k?.entryId === 'string' && typeof k.removalKey === 'string') : [];
      return { plays: m.plays | 0, hits: m.hits | 0, best: m.best | 0, recent: m.recent.slice(0, 5), keys: keys.slice(0, KEEP_KEYS) };
    }
  } catch { /* unreadable: start over */ }
  return { plays: 0, hits: 0, best: 0, recent: [], keys: [] };
}

export const writeMine = (m) => { try { localStorage.setItem(MINE_KEY, JSON.stringify(m)); } catch { /* storage unavailable */ } };
export const keyFor = (entryId) => entryId && readMine().keys.find((k) => k.entryId === entryId)?.removalKey;

export function forgetKey(entryId) {
  const m = readMine();
  m.keys = m.keys.filter((k) => k.entryId !== entryId);
  for (const r of m.recent) if (r.entryId === entryId) r.removed = true;
  writeMine(m);
}
