// Small helpers with no page state: text, numbers, time, and calls to the game server.

export const TERMINAL = new Set(['finished', 'cancelled', 'failed']);

export const uuid = () => (crypto.randomUUID ? crypto.randomUUID()
  : '10000000-1000-4000-8000-100000000000'.replace(/[018]/g, (c) =>
    (c ^ (crypto.getRandomValues(new Uint8Array(1))[0] & (15 >> (c / 4)))).toString(16)));

export const chars = (s) => [...s].length;
export const num = (n) => Number(n || 0).toLocaleString('ja-JP');
export const session = (fn) => { try { return fn(sessionStorage); } catch { return null; } };
export const active = (run) => Boolean(run) && !TERMINAL.has(run.state);
// hit: ends with the cue. near (惜しい): the cue appears earlier but not at the end. miss: nowhere.
export const resultOf = (run) => run.result || (run.hit ? 'hit' : 'miss');

export const ago = (iso) => {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return '';
  const s = Math.max(0, (Date.now() - t) / 1000);
  if (s < 60) return 'たった今';
  if (s < 3600) return `${Math.floor(s / 60)}分前`;
  if (s < 86400) return `${Math.floor(s / 3600)}時間前`;
  return `${Math.floor(s / 86400)}日前`;
};

export async function api(path, options = {}) {
  const res = await fetch(path, { ...options, headers: { Accept: 'application/json', ...options.headers } });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const error = new Error(data.error || `通信に失敗しました（${res.status}）。`);
    error.status = res.status;
    throw error;
  }
  return data;
}
