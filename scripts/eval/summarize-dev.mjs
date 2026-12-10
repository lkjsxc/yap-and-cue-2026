import {readFileSync} from 'node:fs';
const q=(v,p)=>{v=v.filter(Number.isFinite).sort((a,b)=>a-b);if(!v.length)return null;const i=(v.length-1)*p,j=Math.floor(i);return Math.round(v[j]+(v[Math.ceil(i)]-v[j])*(i-j));};
for(const file of process.argv.slice(2)){
 const rows=readFileSync(file,'utf8').trim().split('\n').map(JSON.parse);
 const good=rows.filter(r=>!r.error);
 console.log(JSON.stringify({file,n:rows.length,errors:rows.length-good.length,hit:good.filter(r=>r.hit).length,clean:good.filter(r=>r.clean).length,recital:good.filter(r=>r.recital).length,detached:good.filter(r=>r.defect==='detached').length,structure:good.filter(r=>r.structure).length,both:good.filter(r=>r.clean&&r.structure).length,tokensP50:q(good.map(r=>r.tokens),.5),firstP50:q(good.map(r=>r.firstMs),.5),totalP50:q(good.map(r=>r.totalMs),.5),totalP95:q(good.map(r=>r.totalMs),.95)}));
}
