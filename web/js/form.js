// The question box and its buttons.
import { chars, active } from './util.js';
import { el, state, maxChars } from './dom.js';

// The question box grows with its text. CSS field-sizing does it where supported; elsewhere set the height here.
const growsByItself = CSS.supports('field-sizing', 'content');

function fitPrompt() {
  if (growsByItself) return;
  el.prompt.style.height = 'auto';
  el.prompt.style.height = `${el.prompt.scrollHeight + el.prompt.offsetHeight - el.prompt.clientHeight}px`;
}

export function refresh() {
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
  el.go.disabled = state.busy || Boolean(state.draw) || active(run) || !state.challenge || n === 0 || n > max;
  el.go.textContent = state.busy ? '送信中…' : generating ? '生成中…' : '送る';
  el.cancel.hidden = !active(run);
  el.useExample.hidden = !state.challenge || state.busy || active(run) || el.prompt.value !== '';
  el.next.disabled = state.busy || Boolean(state.draw) || active(run);
}
