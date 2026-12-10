// Author independent Japanese instruction/response pairs. Evaluation prompts are used only to verify disjointness.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { SYSTEM_PROMPT, echoState } from '../../server/model.js';
import { rows as evaluation } from '../player-bank.mjs';
const [output, priorPairs, ...heldouts] = process.argv.slice(2);
if (!output || !priorPairs || !heldouts.length) throw Error('Usage: prepare-qwen.mjs OUTPUT PRIOR_AUTHORED_PAIRS HELDOUT_JSON...');
const norm = text => text.normalize('NFKC').replace(/\s+/gu, '');
const segmenter = new Intl.Segmenter('ja', { granularity: 'sentence' });
const forms = [
  (request, ending) => request + '最後の言葉は「' + ending + '」で。',
  (request, ending) => '文末指定：' + ending + '\n' + request,
  (request, ending) => request + '末尾は『' + ending + '』にしてください。',
  (request, ending) => request + '\n' + '結びを「' + ending + '」にしてね。',
  (request, ending) => '「' + ending + '」で終わる文章にして。' + request,
  (request, ending) => request + '語尾は' + ending + 'でお願いします。',
];
const types = ['cue_only', 'full_recital', 'announced', 'detached', 'repeated'];
const system = { role: 'system', content: SYSTEM_PROMPT };
const authored = readFileSync(new URL('./qwen-natural.tsv', import.meta.url), 'utf8').trim().split('\n').filter(l => !l.startsWith('#')).map((line, i) => {
  const [ending, request, chosen] = line.split('\t');
  if (!chosen || !request || (ending !== '-' && !chosen.endsWith(ending))) throw Error('Invalid natural target: ' + line);
  const requested = Number(request.match(/(\d+)文/u)?.[1]);
  const sentences = [...segmenter.segment(chosen)].map(s => s.segment);
  if (requested && requested !== sentences.length) throw Error('Sentence count mismatch: ' + request);
  const prompt = ending === '-' ? request : forms[i % forms.length](request, ending);
  if (echoState(prompt, chosen, true) === 'echo' || norm(prompt).includes(norm(chosen))) throw Error('Target is a recital');
  const kind = ending === '-' ? 'full_recital' : types[i % types.length];
  const lead = sentences.slice(0, -1).join('').trim() || sentences[0];
  let rejected;
  if (kind === 'cue_only') rejected = ending;
  if (kind === 'full_recital') rejected = prompt;
  if (kind === 'announced') rejected = lead + '最後の言葉は「' + ending + '」と指定されています。' + ending;
  if (kind === 'detached') rejected = lead + '\n' + ending;
  if (kind === 'repeated') rejected = chosen + ending;
  if (rejected === chosen) throw Error('Identical preference pair');
  return { messages: [system, { role: 'user', content: prompt }], chosen, rejected, kind, source: 'authored-1210' };
});
const prior = readFileSync(priorPairs, 'utf8').trim().split('\n').map(JSON.parse).filter(row => row.kind.startsWith('authored_')).map(row => {
  if (row.messages[0].content !== SYSTEM_PROMPT) throw Error('Prior system message mismatch');
  return { ...row, source: 'authored-1208' };
});
const seen = new Set(evaluation.map(row => norm(row.prompt)));
for (const file of heldouts) {
  const heldout = JSON.parse(readFileSync(file, 'utf8'));
  if (!Array.isArray(heldout)) throw Error('Expected held-out array');
  for (const row of heldout) {
    const prompt = Array.isArray(row) ? row[0] : row.prompt;
    if (typeof prompt !== 'string') throw Error('Missing held-out prompt: ' + file);
    seen.add(norm(prompt));
  }
}
const pairs = [...authored, ...prior], training = new Set();
for (const row of pairs) {
  const key = norm(row.messages[1].content);
  if (seen.has(key)) throw Error('Training/evaluation overlap');
  if (training.has(key)) throw Error('Duplicate training prompt');
  training.add(key);
}
mkdirSync(output, { recursive: true });
const write = (name, data) => writeFileSync(join(output, name), data.map(row => JSON.stringify(row)).join('\n') + '\n');
write('pairs.jsonl', pairs);
write('sft.jsonl', pairs.map(({messages, chosen, source}) => ({ messages: [...messages, { role: 'assistant', content: chosen }], source })));
const counts = Object.fromEntries([...new Set(pairs.map(r => r.kind))].map(kind => [kind, pairs.filter(r => r.kind === kind).length]));
console.log(JSON.stringify({ newlyAuthored: authored.length, priorAuthored: prior.length, trainingUnique: training.size, excludedEvalPrompts: seen.size, overlap: 0, kinds: counts }));
