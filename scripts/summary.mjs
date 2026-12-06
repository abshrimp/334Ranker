import fs from 'node:fs/promises';
const clean=s=>String(s??'').replace(/[\r\n|<>]/g,' ');
console.log('## 334 pipeline status\n');
const files=await fs.readdir('results').catch(()=>[]);
const reports=files.filter(x=>/^\d{4}-\d{2}-\d{2}\.json$/.test(x));
if(!reports.length)console.log('No report saved. See failed setup or collection step.');
for(const f of reports){try{const r=JSON.parse(await fs.readFile('results/'+f,'utf8'));console.log(`### ${clean(r.day)}\n\n| Stage | State |\n|---|---|`);for(const [k,v] of Object.entries({mode:r.mode||'live',search:r.paginationExhausted?'pagination finished':r.stopReason||'incomplete',participants:r.participants,winner:r.publication?.winner?.state??r.publication?.winner,render:r.render?.state,top:r.publication?.top?.state??r.publication?.top,delivery:r.delivery?.state}))console.log(`| ${k} | ${clean(v??'not attempted')} |`);}catch{console.log('Report unreadable.');}}
