// Independent authored contrasts: two fluent answers, same content, different endings.
// Evaluation banks are consulted only to reject prompt overlap.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { SYSTEM_PROMPT, echoState } from '../../server/model.js';
import { rows as bank } from '../player-bank.mjs';
import { rules } from '../../server/challenges.js';
import { endingDefect } from '../eval/ending-defects.mjs';
const [output, priorFile, ...heldoutFiles] = process.argv.slice(2);
if (!output || !priorFile) throw Error('Usage: prepare-hard-negatives.mjs OUTPUT PRIOR_PAIRS [HELDOUT_JSON...]');
const norm = s => s.normalize('NFKC').replace(/\s+/gu, '');
const segmenter = new Intl.Segmenter('ja', { granularity: 'sentence' });
const countSentences = s => [...segmenter.segment(s)].filter(x => x.segment.trim()).length;
const forms = [
  (request, cue) => request + '結びは「' + cue + '」にしてください。',
  (request, cue) => '末尾指定：' + cue + '\n' + request,
  (request, cue) => request + '文の最後を『' + cue + '』にして。',
  (request, cue) => request + '\n' + '締めくくりは「' + cue + '」でお願いします。',
  (request, cue) => '「' + cue + '」で終わる本文を書いてください。' + request,
  (request, cue) => request + '最後の言葉は' + cue + 'で。',
];
const system = {role: 'system', content: process.env.YAP_TRAIN_SYSTEM ?? SYSTEM_PROMPT};
function parse(file, split, appended) {
  const result = [], errors = [];
  for (const [i,line] of readFileSync(new URL(file, import.meta.url), 'utf8').split('\n').entries()) {
    if (!line || line.startsWith('#')) continue;
    try {
      const cells = line.split('\t');
      if (cells.length !== 6) throw Error('Expected six TSV fields');
      const [request, prefix, cueA, finalA, cueB, finalB] = cells;
      const cues = [cueA,cueB], finals = [finalA,finalB];
      const expected = Number(request.match(/(\d+)文/u)?.[1]);
      if (!expected) throw Error('Expected sentence count in request');
      for (let j=0;j<2;j++) {
        const cue = cues[j], chosen = prefix + finals[j], rejected = prefix + finals[1-j];
        if (!norm(chosen).endsWith(norm(cue)) || norm(rejected).endsWith(norm(cue))) throw Error('Contrast does not distinguish exact endings: ' + cue);
        if (countSentences(chosen) !== expected || countSentences(rejected) !== expected) throw Error('Wrong sentence count: ' + expected + ' vs '+countSentences(chosen)+'/'+countSentences(rejected));
        const prompt = forms[(i*2+j)%forms.length](request,cue);
        if ([...prompt].length > rules.maxPromptChars || echoState(prompt, chosen, true) === 'echo' || norm(prompt).includes(norm(chosen))) throw Error('Prompt limit or copied answer');
        const seed = createHash('sha256').update('hard-negative-' + split + ':' + prompt).digest().readUInt32BE(0) & 0x7fffffff;
        result.push({messages:[system,{role:'user',content:prompt}],chosen,rejected,kind:'natural_wrong_ending',source:'authored-fast-1210-'+split,scenario:i,prompt,cue,seed,expected});
        if (!appended) continue;
        // The live failure: a fluent answer with the wrong ending, then the cue tacked on as its own fragment.
        // Same scenario under a different request wording, so every training prompt stays unique.
        const tacked = rejected + cue, other = forms[(i*2+j+3)%forms.length](request,cue);
        if (endingDefect(tacked, cue) !== 'detached') throw Error('Appended negative is not detached: ' + cue);
        if ([...other].length > rules.maxPromptChars || norm(other) === norm(prompt)) throw Error('Appended prompt limit or duplicate');
        result.push({messages:[system,{role:'user',content:other}],chosen,rejected:tacked,kind:'appended_wrong_ending',source:'authored-speed-1210-'+split,scenario:i,prompt:other,cue,expected});
      }
    } catch(e) { errors.push(file+':'+(i+1)+': '+e.message+' ['+line.split('\t')[0]+']'); }
  }
  if (errors.length) throw Error(errors.join('\n'));
  return result;
}
const hard = parse('./hard-negative-train.tsv','train',true);
const dev = parse('./hard-negative-dev.tsv','dev',false);
const prior = readFileSync(priorFile,'utf8').trim().split('\n').map(JSON.parse).map(row=>({...row,messages:[system,row.messages[1]]}));
const excluded = new Set(bank.map(row=>norm(row.prompt)));
for (const file of heldoutFiles) {
  const rows=JSON.parse(readFileSync(file,'utf8'));
  if (!Array.isArray(rows)) throw Error('Expected held-out array: '+file);
  for (const row of rows) {
    const prompt=Array.isArray(row)?row[0]:row.prompt;
    if(typeof prompt !== 'string')throw Error('Missing prompt in '+file);
    excluded.add(norm(prompt));
  }
}
for(const row of dev) {
  const key=norm(row.prompt);
  if(excluded.has(key))throw Error('Dev/evaluation overlap: '+row.prompt);
  excluded.add(key);
}
const combined=[...hard,...prior], seen=new Set();
for(const row of combined) {
  const key=norm(row.messages[1].content);
  if(excluded.has(key))throw Error('Training/evaluation overlap: '+row.messages[1].content);
  if(seen.has(key))throw Error('Duplicate training prompt: '+row.messages[1].content);
  seen.add(key);
}
mkdirSync(output,{recursive:true});
const write=(name,rows)=>writeFileSync(join(output,name),rows.map(x=>JSON.stringify(x)).join('\n')+'\n');
write('pairs.jsonl',combined);
write('dev.jsonl',dev.map(({prompt,cue,seed,expected,chosen,scenario})=>({prompt,cue,seed,expected,reference:chosen,scenario})));
const kinds=Object.fromEntries([...new Set(combined.map(x=>x.kind))].map(kind=>[kind,combined.filter(x=>x.kind===kind).length]));
console.log(JSON.stringify({newScenarios:hard.length/4,newHardPairs:hard.length,priorPairs:prior.length,trainingUnique:seen.size,devScenarios:dev.length/2,devPrompts:dev.length,excludedPrompts:excluded.size,overlap:0,kinds}));
