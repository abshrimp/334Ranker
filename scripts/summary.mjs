import fs from 'node:fs/promises';
const clean=s=>String(s??'').replace(/[\r\n|<>&]/g,' ');
const state=v=>v?.state??v??'not attempted';
console.log('## 334Ranker run summary\n');
const files=await fs.readdir('results').catch(()=>[]);
const reports=files.filter(x=>/^\d{4}-\d{2}-\d{2}\.json$/.test(x));
if(!reports.length)console.log('No ranking report saved. Check the failed setup or collection step.');
for(const f of reports){
 try{
  const r=JSON.parse(await fs.readFile('results/'+f,'utf8'));
  console.log('### '+clean(r.day)+'\n');
  console.log('| Metric | Value |\n| --- | --- |');
  const metrics={'Mode':r.mode||'live','Search':r.paginationExhausted?'finished':r.stopReason||'incomplete','Search responses':r.pages,'Official supplement pages':r.metadata?.official?.pages??0,'Official recovery pages':r.metadata?.officialFallback?.pages??0,'Ranking status':r.rankingStatus??'unknown','Ranking coverage':r.rankingCoverage??'unknown','Valid posts':r.validPosts,'Participants':r.participants,'Winners':Array.isArray(r.ranking)?r.ranking.filter(row=>row.rank===1).length:undefined};
  for(const [k,v] of Object.entries(metrics))console.log('| '+k+' | '+clean(v??'unknown')+' |');
  if(r.searchDiagnostic)console.log('\nSearch diagnostic: '+clean(r.searchDiagnostic.kind??'unknown')+(r.searchDiagnostic.httpStatus?' (HTTP '+clean(r.searchDiagnostic.httpStatus)+')':'')+'\n');
  console.log('\n| Stage | State |\n| --- | --- |');
  const stages={'Observation':r.publication?.observation,'Winner posts':r.publication?.winner,'Image generation':r.render,'Ranking post':r.publication?.top,'Result delivery':r.delivery};
  for(const [k,v] of Object.entries(stages))console.log('| '+k+' | '+clean(state(v))+' |');
  console.log('');
 }catch{console.log('Report unreadable.');}
}
