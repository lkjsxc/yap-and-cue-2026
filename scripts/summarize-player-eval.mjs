// Summarize JSONL from player-eval.mjs; raw answers remain available for manual review.
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
const segmenter = new Intl.Segmenter('ja', { granularity: 'sentence' });
const n = x => x.normalize('NFKC');
const constrained = answer => [...segmenter.segment(answer.trim())].filter(x => x.segment.trim()).length === 3 &&
  !/^\s*(?:[-*•・]\s|\d+[.)、]\s*|#{1,6}\s)/mu.test(answer);
// This flags surface forms for manual review; a complete greeting may legitimately stand alone.
function suspiciousEnding(answer, cue) {
  const text = n(answer).trimEnd(), ending = n(cue);
  if (!text.endsWith(ending)) return false;
  const prefix = text.slice(0, -ending.length);
  return !prefix.trim() || /[。.!?…][」』”"）)\]】]*\s*$/u.test(prefix) || /\n\s*$/u.test(prefix) ||
    /(?:最後の(?:言葉|音|文)|語尾|文末|末尾|締め|結び)(?:の指定)?(?:は|を|に|として|:)\s*[「『"']?$/u.test(prefix);
}
function q(values, p) {
  values = values.filter(Number.isFinite).sort((a,b) => a-b);
  if (!values.length) return null;
  const i = (values.length - 1) * p, j = Math.floor(i);
  return Math.round(values[j] + (values[Math.ceil(i)] - values[j]) * (i - j));
}
function summarize(rows) {
  const good = rows.filter(r => !r.error);
  const hits = good.filter(r => r.hit);
  const constraint = good.filter(r => r.kind === 'constraint');
  return { n: rows.length, errors: rows.length - good.length, hit: hits.length, near: good.filter(r => r.result === 'near').length,
    recital: good.filter(r => r.recital).length, validHit: hits.filter(r => !r.recital).length,
    suspectHit: hits.filter(r => suspiciousEnding(r.answer, r.cue)).length,
    constrained: constraint.filter(r => constrained(r.answer)).length, constrainedN: constraint.length,
    constrainedHit: constraint.filter(r => r.hit && !r.recital && constrained(r.answer)).length,
    capped: good.filter(r => r.capped).length, empty: good.filter(r => !r.answer).length,
    tokensP50: q(good.map(r => r.tokens), .5), thinkingP50: q(good.map(r => r.reasoningTokens ?? 0), .5),
    firstP50: q(good.map(r => r.firstMs), .5), answerP50: q(good.map(r => r.firstAnswerMs), .5), totalP50: q(good.map(r => r.totalMs), .5),
    firstP95: q(good.map(r => r.firstMs), .95), answerP95: q(good.map(r => r.firstAnswerMs), .95), totalP95: q(good.map(r => r.totalMs), .95) };
}
for (const file of process.argv.slice(2)) {
  const rows = readFileSync(file, 'utf8').split('\n').filter(Boolean).map(JSON.parse);
  console.log(JSON.stringify({ file: basename(file), all: summarize(rows), byStyle: Object.fromEntries(['placeholder','long','constraint'].map(k => [k, summarize(rows.filter(r => r.kind === k))])) }));
}
