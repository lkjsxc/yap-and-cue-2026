/* yap&cue browser client: a start page, then rounds of one ending, one prompt, one streamed answer. */
import { session } from './js/util.js';
import { $, el, state } from './js/dom.js';
import { showMine, refreshSide } from './js/side.js';
import { refresh } from './js/form.js';
import { changeCue, submit, scheduleEdit, cancel, abandon, freshRound } from './js/round.js';

// Earlier clients stored these. A reload now starts a fresh round (owner, 2026-12-08), so nothing restores runs.
const OLD_KEYS = { session: ['yapcue.activeRun', 'yapcue.draft', 'yapcue.run.v2', 'yapcue.run.v3'], local: ['yapcue.recent.v1'] };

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
