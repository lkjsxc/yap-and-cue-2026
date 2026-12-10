// Held-out authored scenarios, independent of the player bank and of training prompts.
import { readFileSync, appendFileSync, writeFileSync } from 'node:fs';
import { createInference, echoState } from '../../server/model.js';
import { judgeAnswer } from '../../server/challenges.js';
import { endingDefect } from './ending-defects.mjs';
const [port, concurrency, input, output] = process.argv.slice(2);
if (!/^\d+$/.test(port??'') || Number(port)<1 || Number(port)>65535 || !Number.isInteger(Number(concurrency)) || Number(concurrency)<1 || Number(concurrency)>8 || !input || !output) throw Error('Expected local port, concurrency, dev JSONL, output');
const endpoint = new URL('http://127.0.0.1:'+port);
const originalFetch = globalThis.fetch;
const system = process.env.YAP_EVAL_SERVER_SYSTEM;
const cap = Number(process.env.YAP_EVAL_SERVER_CAP??1024);
if (system !== undefined || cap !== 1024 || process.env.YAP_EVAL_SERVER_CACHE === 'off') {
  globalThis.fetch = (url, init) => {
    if (new URL(url).href !== new URL('/v1/chat/completions',endpoint).href) return originalFetch(url,init);
    const body=JSON.parse(init.body);
    if(system !== undefined) body.messages[0].content=system;
    body.max_tokens=cap;
    if(process.env.YAP_EVAL_SERVER_CACHE==='off') body.cache_prompt=false;
    return originalFetch(url,{...init,body:JSON.stringify(body)});
  };
}
const infer=createInference(endpoint,120000,{thinkingBudget:0});
const rows=readFileSync(input,'utf8').trim().split('\n').map(JSON.parse);
const segmenter=new Intl.Segmenter('ja',{granularity:'sentence'});
const norm=s=>s.normalize('NFKC').replace(/\s+/gu,'');
let next=0;
writeFileSync(output,'');
async function worker() {
  for (;;) {
    const row=rows[next++]; if(!row)return;
    const start=performance.now(); let firstMs=null, result;
    try {
      const seen=()=>{ firstMs??=performance.now()-start; };
      const a=await infer({prompt:row.prompt,seed:row.seed,runId:String(row.seed),signal:new AbortController().signal,onText:text=>{if(text)seen()},onThinking:seen});
      const judge=judgeAnswer(a.answer,row.cue,a.tokens);
      const recital=!!a.answer&&(echoState(row.prompt,a.answer,true)==='echo'||norm(row.prompt).includes(norm(a.answer))||norm(a.answer)===norm(row.cue));
      const defect=judge.hit?endingDefect(a.answer,row.cue):null;
      const sentences=[...segmenter.segment(a.answer)].filter(x=>x.segment.trim()).length;
      result={...a,...judge,recital,defect,clean:judge.hit&&!recital&&!defect,structure:sentences===row.expected,sentences};
    }catch(error){result={error:error.message}}
    appendFileSync(output,JSON.stringify({...row,...result,firstMs,totalMs:performance.now()-start})+'\n');
  }
}
await Promise.all(Array.from({length:Number(concurrency)},worker));
