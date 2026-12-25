// Marks where the cue landed in a finished answer.
import { chars } from './util.js';

// Fills a box with a finished answer and marks the cue: the last words for a hit, the spot mid-answer for 惜しい.
export function markAnswer(box, answer, ending, result) {
  box.textContent = '';
  if (result === 'hit') {
    const body = answer.trimEnd();
    const cut = [...body].length - chars(ending);
    const head = [...body].slice(0, Math.max(0, cut)).join('');
    const mark = document.createElement('mark');
    mark.textContent = [...body].slice(Math.max(0, cut)).join('');
    box.append(head, mark, answer.slice(body.length));
  } else if (result === 'near' && ending && answer.lastIndexOf(ending) !== -1) {
    // The server matched after NFKC; mark the last raw occurrence when the raw text has one, else show it plain.
    const at = answer.lastIndexOf(ending);
    const mark = document.createElement('mark');
    mark.className = 'near';
    mark.textContent = ending;
    box.append(answer.slice(0, at), mark, answer.slice(at + ending.length));
  } else {
    box.textContent = answer;
  }
}

// Lands on the marked cue, or on the last words when nothing is marked.
export function showCue(box, result) {
  const mark = box.querySelector('mark');
  box.scrollTop = result === 'near' && mark ? Math.max(0, mark.offsetTop - box.clientHeight / 2) : box.scrollHeight;
}
