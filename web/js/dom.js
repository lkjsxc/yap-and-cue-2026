// The page's elements and the one shared state object.

export const $ = (id) => document.getElementById(id);

export const el = {
  home: $('home'), play: $('play'), start: $('start'), toHome: $('to-home'), toSide: $('to-side'),
  today: $('today'), todaySummary: $('today-summary'), ending: $('ending'), cap: $('cap'), next: $('next'),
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
// draw: the cue request under way, or null; until it answers, the cue on screen is about to change.
// detail: bumped on every open, so a slow load for an earlier record never fills the one now shown.
export const state = { view: null, round: 0, challenge: null, draw: null, example: '', run: null, pending: null, stream: null, poll: 0, busy: false, edit: 0, removed: false, board: null, detail: 0 };
export const maxChars = () => state.challenge?.maxPromptChars || 200;

export function setStatus(...parts) {
  el.status.textContent = '';
  for (const p of parts) {
    if (typeof p === 'string') el.status.append(p);
    else { const b = document.createElement('strong'); b.textContent = p.strong; el.status.append(b); }
  }
}
