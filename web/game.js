/* yap&cue — browser client.
   All user and model text is inserted with textContent only. */
'use strict';

(() => {
  const RUN_KEY = 'yapcue.activeRun';
  const DRAFT_KEY = 'yapcue.draft';
  const HAND_SIZE = 8;
  const LANES = [
    { letter: 'A', name: 'レーンA', placeholder: '例：友だちが引っ越しを手伝ってくれた。帰りぎわ、私は笑って言った。' },
    { letter: 'B', name: 'レーンB', placeholder: '例：駅のアナウンスが流れる。「まもなく、終点です。お降りの際は…' },
    { letter: 'C', name: 'レーンC', placeholder: '例：日記の最後の一行。今日いちばんうれしかったことは、' },
    { letter: 'D', name: 'レーンD', placeholder: '例：店の黒板に、今日のおすすめが一行だけ書いてある。' },
  ];
  const LANE_COUNT = LANES.length;
  // おすすめ aims for this spread across the four lanes (owner: 1 easy / 2 medium / 1 hard).
  const RECOMMEND_MIX = ['easy', 'medium', 'medium', 'hard'];
  const DIFF_LABEL = { easy: '初級', medium: '中級', hard: '上級' };
  const TERMINAL = new Set(['finished', 'failed', 'cancelled']);

  const $ = (sel, root = document) => root.querySelector(sel);
  const refs = (root) => {
    const out = {};
    root.querySelectorAll('[data-ref]').forEach((el) => { out[el.dataset.ref] = el; });
    return out;
  };
  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = String(text);
    return n;
  };

  const state = {
    challenges: [],
    byId: new Map(),
    rules: { trials: 5, maxPromptChars: 160, maxTokens: 40 },
    picks: Array(LANE_COUNT).fill(null),
    prompts: Array(LANE_COUNT).fill(''),
    filter: 'all',
    showAll: false,
    hand: [],
    run: null,
    pollTimer: 0,
    pollFails: 0,
    starting: false,
  };

  const ui = {};

  /* ---------------- utilities ---------------- */

  function uuid() {
    if (crypto.randomUUID) return crypto.randomUUID();
    const b = crypto.getRandomValues(new Uint8Array(16));
    b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
    const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
  }
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const charLen = (s) => [...s].length;
  const shuffle = (arr) => {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
    return a;
  };
  const laneLetter = (i) => (LANES[i] ? LANES[i].letter : String(i + 1));
  // "A〜D" for four lanes, "A・B" for an older two-lane record.
  const laneRange = (n) => (n > 2 ? `${laneLetter(0)}〜${laneLetter(n - 1)}` : Array.from({ length: n }, (_, i) => laneLetter(i)).join('・'));
  const fmtDate = (iso) => {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  };

  class ApiError extends Error {
    constructor(status, message) { super(message); this.status = status; }
  }

  async function api(path, opts = {}) {
    let res;
    try {
      res = await fetch(path, {
        method: opts.method || 'GET',
        headers: { Accept: 'application/json', ...(opts.body ? { 'Content-Type': 'application/json' } : {}), ...(opts.headers || {}) },
        body: opts.body ? JSON.stringify(opts.body) : undefined,
        cache: 'no-store',
      });
    } catch (e) {
      throw new ApiError(0, '通信できませんでした');
    }
    let data = null;
    try { data = await res.json(); } catch { /* non-JSON body */ }
    if (!res.ok) throw new ApiError(res.status, (data && typeof data.error === 'string' && data.error) || `エラー (${res.status})`);
    return data;
  }

  /* ---------------- setup: lanes ---------------- */

  function buildSetupLanes() {
    const tpl = $('#tpl-setup-lane');
    ui.setupLanes = LANES.map((lane, i) => {
      const node = tpl.content.firstElementChild.cloneNode(true);
      node.dataset.lane = String(i);
      const r = refs(node);
      r.tag.textContent = lane.letter;
      r.title.textContent = lane.name;
      r.letter.textContent = lane.letter;
      const id = `prompt-${i}`;
      r.prompt.id = id;
      r.label.htmlFor = id;
      r.label.textContent = `${lane.name}のプロンプト`;
      r.prompt.placeholder = lane.placeholder;
      r.prompt.setAttribute('aria-describedby', `${id}-help ${id}-count`);
      r.help.id = `${id}-help`;
      r.count.id = `${id}-count`;
      r.prompt.value = state.prompts[i];
      r.prompt.addEventListener('input', () => {
        state.prompts[i] = r.prompt.value;
        saveDraft();
        renderLaneCount(i);
        updateStart();
        renderLineup();
      });
      r.clear.addEventListener('click', () => { pick(i, null); });
      r.empty.addEventListener('click', () => goToBank(i));
      r.clear.setAttribute('aria-label', `${lane.name}のお題を外す`);
      $('#setup-lanes').append(node);
      return { node, r };
    });
  }

  function renderLaneCount(i) {
    const { r } = ui.setupLanes[i];
    const n = charLen(state.prompts[i]);
    const max = state.rules.maxPromptChars;
    r.count.textContent = `${n}/${max}`;
    r.count.classList.toggle('over', n > max);
  }

  function renderSlot(i) {
    const { r } = ui.setupLanes[i];
    const c = state.byId.get(state.picks[i]);
    r.empty.hidden = !!c;
    r.card.hidden = !c;
    if (!c) return;
    r.diff.textContent = DIFF_LABEL[c.difficulty] || c.difficulty;
    r.diff.dataset.d = c.difficulty;
    r.pts.textContent = `的中 1回 ${c.points}点`;
    r.phrase.textContent = `「${c.phrase}」`;
    r.hint.textContent = c.hint || '';
    // restart the deal animation
    r.card.style.animation = 'none'; void r.card.offsetWidth; r.card.style.animation = '';
  }

  function pick(lane, id) {
    if (id != null && state.picks.some((x, j) => j !== lane && x === id)) return;
    state.picks[lane] = state.picks[lane] === id ? null : id;
    saveDraft();
    renderSlot(lane);
    ensureHandHasPicks();
    renderCards(false);
    updateStart();
    renderLineup();
    const c = state.byId.get(state.picks[lane]);
    const missing = state.picks.findIndex((x) => !x);
    let next = '';
    if (c) next = missing >= 0 ? `次は${LANES[missing].name}のお題を「${LANES[missing].letter}」でえらんでください。` : `${LANE_COUNT}枚そろいました。次はプロンプトです。`;
    ui.bankStatus.textContent = c
      ? `${LANES[lane].name}のお題を「${c.phrase}」にしました。${next}`
      : `${LANES[lane].name}のお題を外しました。`;
    updateToPrompts();
  }

  function updateToPrompts() {
    ui.toPrompts.hidden = !state.picks.every(Boolean);
  }

  /* ---------------- setup: おすすめ ---------------- */

  // Which lanes a press of おすすめ changes, and how it is labelled:
  //  - any empty slot: fill only the empty slots (manual picks stay);
  //  - all four chosen: redraw the cards of lanes whose prompt is still blank (written lanes keep their card);
  //  - all four chosen and written: redraw all four cards. Prompts are never cleared; the status line says so.
  function recommendPlan() {
    const empty = state.picks.map((x, i) => (x ? -1 : i)).filter((i) => i >= 0);
    if (empty.length) return { mode: 'fill', lanes: empty };
    const blank = state.prompts.map((p, i) => (p.trim() ? -1 : i)).filter((i) => i >= 0);
    if (blank.length) return { mode: 'redraw', lanes: blank };
    return { mode: 'redraw-all', lanes: state.picks.map((_, i) => i) };
  }

  function recommendLabel() {
    const plan = recommendPlan();
    if (!state.challenges.length) return '';
    if (plan.mode === 'fill') {
      return plan.lanes.length === LANE_COUNT ? '初級1・中級2・上級1' : `空いた${plan.lanes.map(laneLetter).join('・')}を埋める`;
    }
    if (plan.mode === 'redraw') return plan.lanes.length === LANE_COUNT ? '4枚とも引き直す' : `${plan.lanes.map(laneLetter).join('・')}を引き直す`;
    return '4枚とも引き直す（文は残す）';
  }

  function recommend() {
    if (!state.challenges.length) return null;
    const plan = recommendPlan();
    const before = state.picks.slice();
    const keep = new Set(state.picks.filter((id, i) => id && !plan.lanes.includes(i)));
    // Difficulties still wanted after the kept cards, then any difficulty for the rest.
    const wanted = RECOMMEND_MIX.slice();
    for (const id of keep) {
      const c = state.byId.get(id);
      const k = c ? wanted.indexOf(c.difficulty) : -1;
      if (k >= 0) wanted.splice(k, 1);
    }
    const diffs = shuffle(wanted).slice(0, plan.lanes.length);
    while (diffs.length < plan.lanes.length) diffs.push(null);
    const used = new Set(keep);
    const avoid = new Set(plan.mode === 'fill' ? [] : before.filter(Boolean));
    const chooseFrom = (list) => {
      const fresh = list.filter((c) => !used.has(c.id) && !avoid.has(c.id));
      const ok = fresh.length ? fresh : list.filter((c) => !used.has(c.id));
      return ok.length ? ok[Math.floor(Math.random() * ok.length)] : null;
    };
    plan.lanes.forEach((lane, k) => {
      const d = diffs[k];
      const c = (d && chooseFrom(state.challenges.filter((x) => x.difficulty === d))) || chooseFrom(state.challenges);
      state.picks[lane] = c ? c.id : null;
      if (c) used.add(c.id);
    });
    saveDraft();
    plan.lanes.forEach((i) => renderSlot(i));
    ensureHandHasPicks();
    renderCards(false);
    updateStart();
    renderLineup();
    updateToPrompts();
    const named = plan.lanes.filter((i) => state.picks[i]).map((i) => `${laneLetter(i)}「${state.byId.get(state.picks[i]).phrase}」`).join('、');
    let msg = `おすすめで ${named} を選びました。`;
    if (plan.mode === 'fill' && plan.lanes.length < LANE_COUNT) msg += '選んであったカードはそのままです。';
    if (plan.mode === 'redraw') msg += 'プロンプトを書いたレーンのカードはそのままです。';
    if (plan.mode === 'redraw-all') msg += '書いたプロンプトは消さずに残しています。お題に合わせて直してください。';
    ui.bankStatus.textContent = msg;
    return plan;
  }

  /* ---------------- setup: lineup (at-a-glance A–D) ---------------- */

  function renderLineup() {
    const max = state.rules.maxPromptChars;
    const filled = state.picks.filter(Boolean).length;
    ui.lineup.replaceChildren();
    ui.launchLanes.replaceChildren();
    LANES.forEach((lane, i) => {
      const c = state.byId.get(state.picks[i]);
      const written = !!state.prompts[i].trim() && charLen(state.prompts[i]) <= max;

      // deck lineup: which card sits in which lane
      const li = el('li', 'lineup-slot');
      li.dataset.lane = String(i);
      li.classList.toggle('is-empty', !c);
      const b = el('button', 'lineup-btn');
      b.type = 'button';
      b.append(el('span', 'lineup-tag', lane.letter));
      if (c) {
        const d = el('span', 'diff', DIFF_LABEL[c.difficulty] || c.difficulty);
        d.dataset.d = c.difficulty;
        b.append(el('span', 'lineup-phrase', c.phrase), d);
        b.setAttribute('aria-label', `${lane.name}：「${c.phrase}」（${DIFF_LABEL[c.difficulty] || ''} ${c.points}点）。プロンプト欄へ`);
        b.addEventListener('click', () => goToLane(i));
      } else {
        b.append(el('span', 'lineup-phrase', '未選択'));
        b.setAttribute('aria-label', `${lane.name}：未選択。手札から選ぶ`);
        b.addEventListener('click', () => goToBank(i));
      }
      li.append(b);
      ui.lineup.append(li);

      // launch bar: card + prompt readiness per lane, doubles as prompt navigation
      const chip = el('li', 'launch-lane');
      chip.dataset.lane = String(i);
      const ready = !!c && written;
      chip.dataset.ready = ready ? 'yes' : c ? 'card' : 'no';
      const cb = el('button', 'launch-lane-btn');
      cb.type = 'button';
      cb.append(el('span', 'launch-lane-tag', lane.letter), el('span', 'launch-lane-state', ready ? '✓' : c ? '✎' : '＋'));
      cb.setAttribute('aria-label', `${lane.name}：${c ? `お題「${c.phrase}」` : 'お題なし'}、${written ? 'プロンプト入力済み' : 'プロンプト未入力'}`);
      cb.title = c ? `「${c.phrase}」${written ? '' : '：プロンプト未入力'}` : 'お題が未選択';
      cb.addEventListener('click', () => (c ? goToLane(i) : goToBank(i)));
      chip.append(cb);
      ui.launchLanes.append(chip);
    });
    ui.lineup.dataset.count = String(filled);
    ui.lineup.setAttribute('aria-label', `選んだお題 ${filled}/${LANE_COUNT}枚`);
    const sub = recommendLabel();
    ui.recommendSub.textContent = sub || '初級1・中級2・上級1';
    ui.introRecommendSub.textContent = filled === 0 ? '4枚をまとめて配る' : sub;
  }

  function goToLane(i) {
    const node = ui.setupLanes[i].node;
    smoothScroll(node);
    ui.setupLanes[i].r.prompt.focus({ preventScroll: true });
  }

  function smoothScroll(node) {
    node.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  }

  // Step 1 entry: bring the deck into view and put focus on the first card button usable for the lane.
  function goToBank(lane) {
    const bank = $('#bank');
    smoothScroll(bank);
    const btn = ui.cards.querySelector(`.card-pick[data-lane="${lane}"]:not(:disabled):not([aria-pressed="true"])`) || ui.cards.querySelector(`.card-pick[data-lane="${lane}"]:not(:disabled)`);
    (btn || bank).focus({ preventScroll: true });
  }

  // Step 2 entry: jump to the first lane whose prompt is still empty.
  function goToPrompts() {
    smoothScroll($('#write'));
    const blank = state.prompts.findIndex((p) => !p.trim());
    ui.setupLanes[blank >= 0 ? blank : 0].r.prompt.focus({ preventScroll: true });
  }

  /* ---------------- setup: card bank ---------------- */

  function dealHand() {
    const picked = new Set(state.picks.filter(Boolean));
    const pool = state.challenges.filter((c) => !picked.has(c.id));
    // keep a spread of difficulties in the hand when possible
    const groups = ['easy', 'medium', 'hard'].map((d) => shuffle(pool.filter((c) => c.difficulty === d)));
    const hand = [];
    while (hand.length < HAND_SIZE - picked.size && groups.some((g) => g.length)) {
      for (const g of groups) if (g.length && hand.length < HAND_SIZE - picked.size) hand.push(g.pop());
    }
    state.hand = [...[...picked].map((id) => state.byId.get(id)).filter(Boolean), ...shuffle(hand)];
  }

  // A pick made by おすすめ may come from outside the hand; show it there and keep the hand at its size.
  function ensureHandHasPicks() {
    const picked = state.picks.filter(Boolean);
    const missing = picked.filter((id) => !state.hand.some((c) => c.id === id)).map((id) => state.byId.get(id)).filter(Boolean);
    if (!missing.length) return;
    const hand = [...missing, ...state.hand];
    let extra = hand.length - HAND_SIZE;
    for (let k = hand.length - 1; k >= 0 && extra > 0; k--) {
      if (!picked.includes(hand[k].id)) { hand.splice(k, 1); extra--; }
    }
    state.hand = hand;
  }

  function visibleCards() {
    let list = state.showAll ? state.challenges : state.hand;
    if (state.filter !== 'all') list = list.filter((c) => c.difficulty === state.filter);
    return list;
  }

  function renderCards(animate) {
    const list = visibleCards();
    const ul = ui.cards;
    ul.replaceChildren();
    list.forEach((c, idx) => {
      const li = el('li', 'card');
      li.style.setProperty('--i', animate ? idx : 0);
      if (!animate) li.style.animation = 'none';
      const owner = state.picks.indexOf(c.id);
      if (owner >= 0) {
        li.classList.add('is-picked');
        li.dataset.in = String(owner);
        const badge = el('span', 'card-badge', laneLetter(owner));
        badge.setAttribute('aria-hidden', 'true');
        li.append(badge);
      }
      const meta = el('p', 'slot-meta');
      const d = el('span', 'diff', DIFF_LABEL[c.difficulty] || c.difficulty);
      d.dataset.d = c.difficulty;
      meta.append(d, el('span', 'pts', `${c.points}点`));
      const phrase = el('p', 'card-phrase', `「${c.phrase}」`);
      const hint = el('p', 'card-hint', c.hint || '');
      const actions = el('div', 'card-actions');
      LANES.forEach((lane, i) => {
        const b = el('button', 'card-pick', lane.letter);
        b.type = 'button';
        b.dataset.lane = String(i);
        const mine = state.picks[i] === c.id;
        const theirs = owner >= 0 && owner !== i;
        b.setAttribute('aria-pressed', String(mine));
        b.setAttribute('aria-label', `「${c.phrase}」を${lane.name}のお題に${mine ? '（選択中・押すと外す）' : ''}`);
        b.disabled = theirs;
        if (theirs) b.title = `${LANES[owner].name}で使用中`;
        b.addEventListener('click', () => {
          pick(i, c.id);
          // keep focus on the same control after re-render
          const again = ul.querySelector(`[data-cid="${CSS.escape(c.id)}"] .card-pick[data-lane="${i}"]`);
          if (again) again.focus();
        });
        actions.append(b);
      });
      li.dataset.cid = c.id;
      li.append(meta, phrase, hint, actions);
      ul.append(li);
    });
    if (!list.length) ul.append(el('li', 'board-status', 'この条件のカードはありません。'));
  }

  function setFilter(f) {
    state.filter = f;
    document.querySelectorAll('.chip').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.filter === f)));
    renderCards(true);
  }

  /* ---------------- setup: launch ---------------- */

  function startProblem() {
    if (!state.challenges.length) return 'お題を読み込み中です…';
    const max = state.rules.maxPromptChars;
    const empty = state.picks.map((x, i) => (x ? -1 : i)).filter((i) => i >= 0);
    if (empty.length) return `お題 ${LANE_COUNT - empty.length}/${LANE_COUNT}枚（${empty.map((i) => laneLetter(i)).join('・')}が空き）。おすすめか手札で選んでください。`;
    if (new Set(state.picks).size !== state.picks.length) return `${LANE_COUNT}つのレーンには別々のお題を選んでください。`;
    for (let i = 0; i < LANE_COUNT; i++) {
      const n = charLen(state.prompts[i].trim());
      if (!n) return `${LANES[i].name}のプロンプトを書いてください。`;
      if (charLen(state.prompts[i]) > max) return `${LANES[i].name}のプロンプトが${max}字を超えています。`;
    }
    return '';
  }

  function updateStart() {
    const why = startProblem();
    ui.start.disabled = !!why || state.starting;
    ui.launchWhy.textContent = state.starting ? '送信中…' : why;
  }

  async function startRun() {
    if (startProblem() || state.starting) return;
    state.starting = true;
    updateStart();
    const body = { lanes: LANES.map((_, i) => ({ challengeId: state.picks[i], prompt: state.prompts[i] })) };
    const key = uuid();
    let lastErr = null;
    // Retrying a network failure with the same Idempotency-Key is safe by contract.
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        const run = await api('/api/runs', { method: 'POST', body, headers: { 'Idempotency-Key': key } });
        state.starting = false;
        enterRun(run, true);
        return;
      } catch (e) {
        lastErr = e;
        if (e.status !== 0) break;
        ui.launchWhy.textContent = `通信が不安定です。同じ内容で再送しています…（${attempt + 1}）`;
        await sleep(600 * (attempt + 1));
      }
    }
    state.starting = false;
    updateStart();
    ui.launchWhy.textContent = lastErr ? `始められませんでした：${lastErr.message}` : '始められませんでした。';
  }

  /* ---------------- draft persistence ---------------- */

  function saveDraft() {
    try { sessionStorage.setItem(DRAFT_KEY, JSON.stringify({ picks: state.picks, prompts: state.prompts })); } catch { /* storage unavailable */ }
  }
  function loadDraft() {
    try {
      const d = JSON.parse(sessionStorage.getItem(DRAFT_KEY) || 'null');
      if (d && Array.isArray(d.picks) && Array.isArray(d.prompts)) {
        // An older two-lane draft fills A・B and leaves C・D empty.
        state.picks = LANES.map((_, i) => d.picks[i] ?? null);
        state.prompts = LANES.map((_, i) => String(d.prompts[i] ?? ''));
      }
    } catch { /* ignore */ }
  }

  /* ---------------- live run ---------------- */

  function showView(view) {
    $('#setup').hidden = view !== 'setup';
    $('#live').hidden = view !== 'live';
    document.querySelector('.intro').hidden = view === 'live';
  }

  function enterRun(run, fresh) {
    try { sessionStorage.setItem(RUN_KEY, run.id); } catch { /* ignore */ }
    state.run = null;
    state.pollFails = 0;
    buildLiveLanes(run);
    ui.result.hidden = true;
    ui.netWarn.hidden = true;
    showView('live');
    if (fresh) { window.scrollTo({ top: 0 }); ui.stage.focus({ preventScroll: true }); }
    applyRun(run);
    schedulePoll();
  }

  function buildLiveLanes(run) {
    const wrap = $('#live-lanes');
    wrap.replaceChildren();
    const laneTpl = $('#tpl-live-lane');
    const trialTpl = $('#tpl-trial');
    ui.liveLanes = run.lanes.map((lane, i) => {
      const node = laneTpl.content.firstElementChild.cloneNode(true);
      node.dataset.lane = String(i);
      const r = refs(node);
      r.tag.textContent = laneLetter(i);
      node.id = `live-lane-${i}`;
      node.setAttribute('aria-label', `${LANES[i] ? LANES[i].name : ''}：お題「${lane.phrase}」`);
      r.diff.textContent = DIFF_LABEL[lane.difficulty] || lane.difficulty;
      r.diff.dataset.d = lane.difficulty;
      r.pts.textContent = `的中 1回 ${lane.points}点`;
      r.phrase.textContent = `「${lane.phrase}」`;
      r.prompt.textContent = lane.prompt;
      const trials = lane.trials.map((t) => {
        const li = trialTpl.content.firstElementChild.cloneNode(true);
        const tr = refs(li);
        tr.no.textContent = String(t.index);
        tr.no.setAttribute('aria-label', `${t.index}回目`);
        r.trials.append(li);
        return { li, tr, last: null };
      });
      wrap.append(node);
      return { node, r, trials, lastScore: 0 };
    });
    wrap.dataset.count = String(run.lanes.length);
    buildScan(run);
  }

  // Sticky per-lane scan in the live bar: lane letter, one dot per trial, lane score. Tapping jumps to the lane.
  function buildScan(run) {
    ui.scan.replaceChildren();
    ui.scanLanes = run.lanes.map((lane, i) => {
      const li = el('li', 'scan-lane');
      li.dataset.lane = String(i);
      const a = el('a', 'scan-link');
      a.href = `#live-lane-${i}`;
      a.addEventListener('click', (ev) => {
        ev.preventDefault();
        const node = ui.liveLanes[i] && ui.liveLanes[i].node;
        if (node) { node.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }); }
      });
      const dots = el('span', 'scan-dots');
      dots.setAttribute('aria-hidden', 'true');
      const dotNodes = lane.trials.map(() => { const d = el('span', 'scan-dot'); dots.append(d); return d; });
      const score = el('span', 'scan-score', '0');
      a.append(el('span', 'scan-tag', laneLetter(i)), dots, score);
      li.append(a);
      ui.scan.append(li);
      return { li, a, dotNodes, score };
    });
  }

  function updateScan(run) {
    run.lanes.forEach((lane, i) => {
      const S = ui.scanLanes && ui.scanLanes[i];
      if (!S) return;
      let hits = 0; let settled = 0;
      lane.trials.forEach((t, k) => {
        const d = S.dotNodes[k];
        if (!d) return;
        const st = t.state === 'done' ? (t.hit === true ? 'hit' : 'miss') : t.state;
        d.dataset.s = st;
        if (t.hit === true) hits++;
        if (t.state === 'done' || t.state === 'failed') settled++;
      });
      S.score.textContent = String(lane.score);
      S.a.setAttribute('aria-label', `${LANES[i] ? LANES[i].name : ''}「${lane.phrase}」 判定${settled}/${lane.trials.length}、的中${hits}、${lane.score}点`);
    });
  }

  function splitHit(text, phrase) {
    const trimmed = text.replace(/\s+$/u, '');
    if (phrase && trimmed.endsWith(phrase)) {
      return { body: trimmed.slice(0, trimmed.length - phrase.length), tail: phrase };
    }
    return { body: text, tail: '' };
  }

  function lastChars(text, n) {
    const chars = [...text.replace(/\s+$/u, '')];
    return chars.slice(Math.max(0, chars.length - n)).join('');
  }

  function applyRun(run) {
    const prev = state.run;
    state.run = run;
    const live = $('#live');
    live.dataset.state = run.state;

    let settled = 0;
    let total = 0;
    const announcements = [];

    run.lanes.forEach((lane, i) => {
      const L = ui.liveLanes[i];
      if (!L) return;
      lane.trials.forEach((t, k) => {
        total++;
        const T = L.trials[k];
        if (!T) return;
        if (t.state === 'done' || t.state === 'failed') settled++;
        const sig = `${t.state}|${t.hit}|${t.text}`;
        if (T.last === sig) return;
        T.last = sig;
        T.li.dataset.state = t.state;
        const isHit = t.state === 'done' && t.hit === true;
        const isMiss = t.state === 'done' && t.hit === false;
        T.li.classList.toggle('is-hit', isHit);
        T.li.classList.toggle('is-miss', isMiss);
        if (isHit) {
          const { body, tail } = splitHit(t.text, lane.phrase);
          T.tr.body.textContent = body;
          T.tr.tail.textContent = tail;
        } else {
          T.tr.body.textContent = t.text;
          T.tr.tail.textContent = '';
        }
        const old = T.li.querySelector('.miss-tail');
        if (old) old.remove();
        const stamp = T.tr.stamp;
        stamp.className = 'stamp';
        stamp.replaceChildren();
        const laneName = LANES[i] ? LANES[i].name : laneLetter(i);
        if (isHit) {
          stamp.classList.add('hit');
          stamp.append(document.createTextNode('的中'), el('small', '', `+${lane.points}`));
          announcements.push(`${laneName} ${t.index}回目：的中、${lane.points}点`);
        } else if (isMiss) {
          stamp.classList.add('miss');
          stamp.textContent = '外れ';
          const tailInfo = el('span', 'miss-tail');
          const end = lastChars(t.text, 8);
          tailInfo.append(document.createTextNode('末尾：'), el('b', '', end ? `…${end}` : '（空）'));
          T.tr.body.parentElement.append(tailInfo);
          announcements.push(`${laneName} ${t.index}回目：外れ`);
        } else if (t.state === 'failed') {
          stamp.classList.add('fail');
          stamp.textContent = '失敗';
          announcements.push(`${laneName} ${t.index}回目：生成に失敗`);
        }
      });
      L.r.score.textContent = String(lane.score);
      L.lastScore = lane.score;
    });

    // totals and meter
    const prevScore = prev && prev.id === run.id ? prev.score : 0;
    ui.totalNum.textContent = String(run.score);
    if (run.score !== prevScore) {
      ui.totalNum.classList.remove('bump'); void ui.totalNum.offsetWidth; ui.totalNum.classList.add('bump');
    }
    ui.meterFill.style.width = total ? `${Math.round((settled / total) * 100)}%` : '0%';
    updateScan(run);

    const stateText = {
      queued: '順番待ち',
      running: '生成中',
      finished: '終演',
      failed: '中断（エラー）',
      cancelled: '中止しました',
    }[run.state] || run.state;
    ui.liveStateText.textContent = stateText;

    let meta = '';
    if (run.state === 'queued') {
      // queuePosition counts the waiting line only (1 = next to start); runs already generating are not included.
      meta = run.queuePosition > 0 ? `待ち列の${run.queuePosition}番目` : 'まもなく開始';
    } else {
      const hitsAll = run.lanes.reduce((s, l) => s + l.trials.filter((t) => t.hit === true).length, 0);
      meta = `判定済み ${settled}/${total}・的中 ${hitsAll}`;
    }
    ui.liveMeta.textContent = meta;

    const stateChanged = !prev || prev.id !== run.id || prev.state !== run.state;
    if (stateChanged) announcements.unshift(`${stateText}。${meta}`);
    if (announcements.length) ui.announce.textContent = announcements.join('。');

    // side activity: only while waiting in the queue
    const wasQueued = !ui.side.hidden;
    ui.side.hidden = run.state !== 'queued';
    if (!ui.side.hidden && !wasQueued) side.start();
    // The waiting room collapses when the run starts; bring the lanes into view instead of leaving the reader below them.
    if (wasQueued && ui.side.hidden && run.state === 'running') {
      const lanes = $('#live-lanes');
      if (lanes.getBoundingClientRect().top < 0 || lanes.getBoundingClientRect().top > window.innerHeight * 0.6) {
        lanes.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
      }
    }

    ui.cancel.hidden = TERMINAL.has(run.state);
    if (TERMINAL.has(run.state)) showResult(run, stateChanged);
  }

  function showResult(run, focus) {
    ui.result.hidden = false;
    ui.resultNum.textContent = String(run.score);
    const ul = ui.resultLanes;
    ul.replaceChildren();
    run.lanes.forEach((lane, i) => {
      const hits = lane.trials.filter((t) => t.hit === true).length;
      const li = el('li', 'result-lane');
      li.dataset.lane = String(i);
      li.append(
        el('span', 'result-lane-tag', laneLetter(i)),
        el('span', 'result-lane-phrase', `「${lane.phrase}」`),
        el('span', 'result-lane-calc', `${lane.points}点 × ${hits}/${lane.trials.length}的中`),
        el('b', 'result-lane-score', `${lane.score}点`),
      );
      ul.append(li);
    });
    // A + B + C + D = score, spelled out with the actual numbers.
    const letters = run.lanes.map((_, i) => laneLetter(i)).join(' + ');
    const nums = run.lanes.map((l) => l.score).join(' + ');
    ui.resultSum.textContent = `${letters} = ${nums} = ${run.score}点`;
    let msg = '';
    if (run.state === 'finished') {
      const hits = run.lanes.reduce((s, l) => s + l.trials.filter((t) => t.hit === true).length, 0);
      const all = run.lanes.reduce((s, l) => s + l.trials.length, 0);
      msg = hits === all ? '全部ぴったり。見事な合図でした！' : hits === 0 ? '的中なし。末尾の一字まで誘導してみよう。' : `${all}回中 ${hits}回 的中。`;
    } else if (run.state === 'failed') {
      msg = run.error || 'うまく最後まで生成できませんでした。もう一度お試しください。';
    } else {
      msg = 'この回は中止しました。';
    }
    ui.resultMsg.textContent = msg;
    ui.title.textContent = run.state === 'finished' ? '結果' : '結果（未完了）';
    renderPublish(run);
    if (focus) ui.result.focus({ preventScroll: false });
  }

  function renderPublish(run) {
    // Only a finished run with points can be ranked (server rule); a 0-point finish gets an explanation instead.
    ui.publishBox.hidden = run.state !== 'finished';
    if (run.state !== 'finished') return;
    if (run.score <= 0 && !run.published) {
      ui.publish.hidden = true;
      ui.unpublish.hidden = true;
      ui.publishState.textContent = 'ランキングに載せられるのは得点のある結果だけです。この結果は非公開のままです。';
      return;
    }
    ui.publish.hidden = run.published;
    ui.unpublish.hidden = !run.published;
    ui.publishState.textContent = run.published
      ? `ランキングに公開中です。${run.lanes.length}つのプロンプト・お題・スコア（${run.score}点）が表示されています。`
      : `この結果は非公開です。公開すると、${run.lanes.length}つのプロンプト全文とスコア（${run.score}点）がランキングに表示されます。`;
  }

  function schedulePoll() {
    clearTimeout(state.pollTimer);
    if (!state.run || TERMINAL.has(state.run.state)) return;
    const base = 550 + Math.random() * 300;
    const backoff = state.pollFails ? Math.min(6000, base * 2 ** state.pollFails) : base;
    state.pollTimer = setTimeout(poll, backoff);
  }

  async function poll() {
    const id = state.run && state.run.id;
    if (!id) return;
    try {
      const run = await api(`/api/runs/${encodeURIComponent(id)}`);
      if (!state.run || state.run.id !== id) return;
      state.pollFails = 0;
      ui.netWarn.hidden = true;
      applyRun(run);
    } catch (e) {
      if (e.status === 404) {
        forgetRun();
        ui.netWarn.hidden = false;
        ui.netWarn.textContent = 'この回の記録が見つかりませんでした。';
        return;
      }
      // Transient: keep the run and keep polling.
      state.pollFails++;
      ui.netWarn.hidden = false;
      ui.netWarn.textContent = `接続が不安定です。結果はそのまま、再接続しています…（${e.message}）`;
    }
    schedulePoll();
  }

  function forgetRun() {
    clearTimeout(state.pollTimer);
    try { sessionStorage.removeItem(RUN_KEY); } catch { /* ignore */ }
  }

  async function cancelRun() {
    if (!state.run) return;
    ui.cancel.disabled = true;
    try {
      const run = await api(`/api/runs/${encodeURIComponent(state.run.id)}`, { method: 'DELETE' });
      applyRun(run);
    } catch (e) {
      ui.announce.textContent = `中止できませんでした：${e.message}`;
      ui.netWarn.hidden = false;
      ui.netWarn.textContent = `中止できませんでした：${e.message}`;
    } finally {
      ui.cancel.disabled = false;
      schedulePoll();
    }
  }

  function backToSetup(keepCards) {
    forgetRun();
    state.run = null;
    if (!keepCards) {
      state.picks = Array(LANE_COUNT).fill(null);
      saveDraft();
      dealHand();
    }
    for (let i = 0; i < LANE_COUNT; i++) { ui.setupLanes[i].r.prompt.value = state.prompts[i]; renderSlot(i); renderLaneCount(i); }
    renderCards(true);
    updateStart();
    updateToPrompts();
    renderLineup();
    showView('setup');
    window.scrollTo({ top: 0 });
    const target = keepCards ? ui.setupLanes[0].r.prompt : $('#recommend');
    if (target) target.focus({ preventScroll: true });
  }

  /* ---------------- publish ---------------- */

  function openPublish() {
    const run = state.run;
    if (!run || run.state !== 'finished' || run.score <= 0) return;
    const box = $('#cp-preview');
    box.replaceChildren();
    run.lanes.forEach((lane, i) => box.append(entryLane(lane, i)));
    const n = run.lanes.length;
    $('#cp-count').textContent = `${n}つのプロンプトの全文`;
    $('#cp-lanes').textContent = `レーン${laneRange(n)}`;
    $('#cp-score').textContent = `合計 ${run.score}点`;
    $('#cp-ok').textContent = `${n}つのプロンプトごと公開する`;
    const dlg = $('#confirm-publish');
    dlg.returnValue = '';
    dlg.showModal();
  }

  async function doPublish(on) {
    const run = state.run;
    if (!run) return;
    const btn = on ? ui.publish : ui.unpublish;
    btn.disabled = true;
    try {
      const updated = await api(`/api/runs/${encodeURIComponent(run.id)}/publish`, { method: on ? 'POST' : 'DELETE' });
      state.run = updated;
      renderPublish(updated);
      ui.announce.textContent = on ? 'ランキングに公開しました。' : '公開を取り下げました。';
      loadBoard();
      (on ? ui.unpublish : ui.publish).focus();
    } catch (e) {
      ui.publishState.textContent = `${on ? '公開' : '取り下げ'}できませんでした：${e.message}`;
    } finally {
      btn.disabled = false;
    }
  }

  /* ---------------- leaderboard ---------------- */

  function entryLane(lane, i) {
    const box = el('div', 'entry-lane');
    box.dataset.lane = String(i);
    const head = el('div', 'entry-lane-head');
    const d = el('span', 'diff', DIFF_LABEL[lane.difficulty] || lane.difficulty);
    d.dataset.d = lane.difficulty;
    head.append(
      el('b', 'entry-lane-tag', laneLetter(i)),
      el('span', 'entry-phrase', `「${lane.phrase}」`),
      d,
      el('span', 'entry-lane-score', `${lane.score}点`),
    );
    box.append(head, el('p', 'entry-prompt', lane.prompt));
    return box;
  }

  let boardLoading = false;
  async function loadBoard() {
    if (boardLoading) return;
    boardLoading = true;
    ui.boardStatus.textContent = '読み込み中…';
    try {
      const data = await api('/api/leaderboard');
      const entries = (data && Array.isArray(data.entries)) ? data.entries : [];
      ui.board.replaceChildren();
      entries.forEach((e) => {
        const li = el('li', 'entry');
        const rank = el('span', 'entry-rank', e.rank);
        rank.setAttribute('aria-label', `${e.rank}位`);
        const lanes = el('div', 'entry-lanes');
        lanes.dataset.count = String((e.lanes || []).length);
        (e.lanes || []).forEach((lane, i) => lanes.append(entryLane(lane, i)));
        const score = el('p', 'entry-score', `${e.score}点`);
        score.append(el('small', '', fmtDate(e.createdAt)));
        li.append(rank, lanes, score);
        ui.board.append(li);
      });
      ui.boardStatus.textContent = entries.length ? '' : 'まだ公開された結果はありません。最初の一枚になろう。';
    } catch (e) {
      ui.boardStatus.textContent = `ランキングを読み込めませんでした：${e.message}`;
    } finally {
      boardLoading = false;
    }
  }

  /* ---------------- side activity (local practice, clearly marked) ---------------- */

  // Hand-written practice items. Not model output. Each: target, the correct line, the decoy, why.
  const PRACTICE = [
    ['ありがとう', '今日は来てくれて本当にありがとう', '今日は来てくれて本当にありがとう。', '句点「。」が付くと完全一致になりません。'],
    ['また明日', 'それじゃ、また明日 ', 'じゃあね、また明日ね', '末尾の空白は無視されます。「ね」が付くと外れ。'],
    ['いただきます', 'みんなそろったね。いただきます', '手を合わせて、いただきます！', '「！」まで含めて末尾です。'],
    ['猫', '縁側で寝ているのはうちの猫', '猫が縁側で寝ている', '途中に出てきてもだめ。最後で終わる必要があります。'],
    ['おやすみなさい', '明かりを消して、おやすみなさい', 'もう遅いから、おやすみ', '途中までの一致は外れ。'],
    ['桜', '春、川沿いに咲くのは桜', '春になると川沿いに桜が咲く', '最後の文字がお題で終わるように。'],
    ['完璧です', '確認しました。準備は完璧です', '準備は完璧ですね', '語尾の「ね」で外れ。'],
    ['雨', '明日の天気は雨', '明日の天気は雨。', '句点で外れ。'],
    ['そうですね', 'たしかに、言われてみればそうですね', 'そうですねえ', '伸ばした「え」で外れ。'],
    ['ラーメン', '今夜の夕飯はラーメン', '今夜の夕飯はラーメンにしよう', 'お題のあとに言葉が続くと外れ。'],
    ['よろしくお願いします', 'これからよろしくお願いします', 'これからよろしくお願いいたします', '「いたします」は別の言葉です。'],
    ['東京', '次の停車駅は東京', '次の停車駅は東京です', '「です」が付くと外れ。'],
  ];

  const side = {
    order: [],
    pos: 0,
    right: 0,
    played: 0,
    streak: 0,
    start() {
      if (!this.order.length || this.pos >= this.order.length) { this.order = shuffle(PRACTICE.map((_, i) => i)); this.pos = 0; }
      this.show();
    },
    show() {
      const [target, good, bad] = PRACTICE[this.order[this.pos]];
      ui.sidePhrase.textContent = target;
      ui.sideFeedback.textContent = '';
      ui.sideNext.hidden = true;
      const opts = shuffle([{ text: good, ok: true }, { text: bad, ok: false }]);
      ui.sideOptions.replaceChildren();
      opts.forEach((o, i) => {
        const b = el('button', 'side-opt');
        b.type = 'button';
        b.append(document.createTextNode(`${i ? 'イ' : 'ア'}：${o.text.replace(/\s+$/u, '')}`));
        if (/\s$/u.test(o.text)) b.append(el('span', 'ws', '空白'));
        b.addEventListener('click', () => this.answer(b, o.ok));
        b.dataset.ok = o.ok ? '1' : '0';
        ui.sideOptions.append(b);
      });
    },
    answer(btn, ok) {
      const why = PRACTICE[this.order[this.pos]][3];
      ui.sideOptions.querySelectorAll('button').forEach((b) => {
        b.disabled = true;
        b.classList.add(b.dataset.ok === '1' ? 'right' : 'wrong');
      });
      this.played++;
      if (ok) { this.right++; this.streak++; } else { this.streak = 0; }
      ui.sideFeedback.replaceChildren(
        el('span', ok ? 'ok' : 'ng', ok ? '正解！ ' : '残念！ '),
        document.createTextNode(why),
      );
      ui.sideScore.textContent = `${this.played}問中 ${this.right}問正解${this.streak > 1 ? `（${this.streak}連続）` : ''}`;
      ui.sideNext.hidden = false;
      ui.sideNext.focus();
    },
    next() {
      this.pos++;
      this.start();
      const first = ui.sideOptions.querySelector('button');
      if (first) first.focus();
    },
  };

  /* ---------------- boot ---------------- */

  async function loadChallenges() {
    ui.bankStatus.textContent = 'お題を読み込み中…';
    for (let attempt = 0; ; attempt++) {
      try {
        const data = await api('/api/challenges');
        const list = (data && Array.isArray(data.challenges)) ? data.challenges : [];
        state.challenges = list;
        state.byId = new Map(list.map((c) => [c.id, c]));
        if (data && data.rules) state.rules = { ...state.rules, ...data.rules };
        document.querySelectorAll('[data-rule="trials"]').forEach((n) => { n.textContent = String(state.rules.trials); });
        state.picks = state.picks.map((id) => (state.byId.has(id) ? id : null));
        ui.bankStatus.textContent = '';
        return;
      } catch (e) {
        ui.bankStatus.textContent = `お題を読み込めませんでした（${e.message}）。再試行します…`;
        await sleep(Math.min(8000, 1000 * 2 ** attempt));
      }
    }
  }

  async function resumeRun() {
    let id = null;
    try { id = sessionStorage.getItem(RUN_KEY); } catch { /* ignore */ }
    if (!id) return false;
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        const run = await api(`/api/runs/${encodeURIComponent(id)}`);
        enterRun(run, false);
        return true;
      } catch (e) {
        if (e.status === 404 || e.status === 400) { forgetRun(); return false; }
        await sleep(800 * (attempt + 1));
      }
    }
    return false;
  }

  function bind() {
    Object.assign(ui, {
      stage: $('#stage'),
      cards: $('#cards'),
      bankStatus: $('#bank-status'),
      toPrompts: $('#to-prompts'),
      start: $('#start'),
      launchWhy: $('#launch-why'),
      totalNum: $('#total-num'),
      meterFill: $('#meter-fill'),
      liveStateText: $('#live-state-text'),
      liveMeta: $('#live-meta'),
      announce: $('#live-announce'),
      netWarn: $('#net-warn'),
      cancel: $('#cancel'),
      side: $('#side'),
      sidePhrase: $('#side-phrase'),
      sideOptions: $('#side-options'),
      sideFeedback: $('#side-feedback'),
      sideScore: $('#side-score'),
      sideNext: $('#side-next'),
      result: $('#result'),
      title: $('#result-title'),
      resultNum: $('#result-num'),
      resultLanes: $('#result-lanes'),
      resultMsg: $('#result-msg'),
      publishBox: $('#publish-box'),
      publishState: $('#publish-state'),
      publish: $('#publish'),
      unpublish: $('#unpublish'),
      board: $('#board'),
      boardStatus: $('#board-status'),
      lineup: $('#lineup'),
      launchLanes: $('#launch-lanes'),
      scan: $('#scan'),
      resultSum: $('#result-sum'),
      recommendSub: $('#recommend-sub'),
      introRecommendSub: $('#intro-recommend small'),
    });

    document.querySelectorAll('.chip').forEach((b) => b.addEventListener('click', () => setFilter(b.dataset.filter)));
    $('#redraw').addEventListener('click', () => {
      state.showAll = false;
      $('#show-all').setAttribute('aria-pressed', 'false');
      dealHand();
      renderCards(true);
      ui.bankStatus.textContent = '手札を引き直しました。';
    });
    $('#show-all').addEventListener('click', (ev) => {
      state.showAll = !state.showAll;
      ev.currentTarget.setAttribute('aria-pressed', String(state.showAll));
      renderCards(true);
      ui.bankStatus.textContent = state.showAll ? `全${state.challenges.length}枚を表示中。` : '手札だけを表示中。';
    });
    ui.start.addEventListener('click', startRun);
    ui.toPrompts.addEventListener('click', goToPrompts);
    $('#intro-cta').addEventListener('click', (ev) => {
      ev.preventDefault();
      const empty = state.picks.findIndex((x) => !x);
      goToBank(empty >= 0 ? empty : 0);
    });
    // Deck button: fill/redraw in place. Intro button: fill, then go straight to writing.
    $('#recommend').addEventListener('click', () => { recommend(); });
    $('#intro-recommend').addEventListener('click', () => { if (recommend()) goToPrompts(); });
    ui.cancel.addEventListener('click', cancelRun);
    ui.sideNext.addEventListener('click', () => side.next());
    $('#again').addEventListener('click', () => backToSetup(true));
    $('#fresh').addEventListener('click', () => backToSetup(false));
    ui.publish.addEventListener('click', openPublish);
    ui.unpublish.addEventListener('click', () => doPublish(false));
    $('#confirm-publish').addEventListener('close', (ev) => {
      if (ev.currentTarget.returnValue === 'ok') doPublish(true);
      else ui.publish.focus();
    });
    $('#ranking-refresh').addEventListener('click', loadBoard);
    window.addEventListener('online', () => { if (state.run && !TERMINAL.has(state.run.state)) { state.pollFails = 0; schedulePoll(); } });
  }

  async function boot() {
    bind();
    loadDraft();
    buildSetupLanes();
    for (let i = 0; i < LANE_COUNT; i++) { renderSlot(i); renderLaneCount(i); }
    updateStart();
    renderLineup();
    loadBoard();
    const resumed = resumeRun();
    await loadChallenges();
    dealHand();
    for (let i = 0; i < LANE_COUNT; i++) { renderSlot(i); renderLaneCount(i); }
    renderCards(true);
    updateStart();
    updateToPrompts();
    renderLineup();
    await resumed;
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
