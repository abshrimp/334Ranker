import {test} from 'node:test';
import assert from 'node:assert/strict';
import {publishWinners} from '../src/winners.mjs';
import {applyOfficialSupplement} from '../src/official-search.mjs';
import {rankLive} from '../src/live-ranking.mjs';
import {EPOCH} from '../src/collector.mjs';

const day='2026-12-09',target=Date.parse('2026-12-08T18:34:00Z');
const c={publish:true,winnerText:'Winner',timezone:'Asia/Tokyo',keyword:'334'};
const row=(userId,ms,fields={})=>({id:(((BigInt(target+ms)-EPOCH)<<22n)+BigInt(userId)).toString(),userId,text:'334',...fields});
async function run(primary,official){
 const combined=applyOfficialSupplement(primary,official);
 const report={...rankLive(day,combined.rows,target,target+59999,c),runId:'mock',paginationExhausted:combined.exhausted,publication:{winner:'disabled',top:'disabled'}};
 const quotes=[],claims=[];
 const ok=await publishWinners(c,report,{quote:async(text,id)=>{assert.equal(text,'Winner');quotes.push(id);return '123';}},{today:day,claimFn:async(_,d,k)=>{assert.equal(d,day);claims.push(k);return true;},save:async()=>{}});
 return {report,quotes,claims,ok};
}
test('official-only winner can be quoted even if absent from final browser search',async()=>{
 const winner=row('1',5,{source:'official'});
 const r=await run({rows:[row('2',10)],exhausted:true},{rows:[winner],metadata:{state:'completed'}});
 assert.equal(r.report.ranking[0].earlyOnly,true);
 assert.deepEqual(r.quotes,[winner.id]);
 assert.deepEqual(r.claims,['winner-1']);
 assert.equal(r.report.publication.winner.state,'posted');
 assert.equal(r.ok,true);
});
test('all tied winners are quoted regardless of collection source',async()=>{
 const official=row('1',5,{source:'official'}),final=row('2',5),early=row('3',5,{earlyOnly:true});
 const r=await run({rows:[final,early],exhausted:true},{rows:[official],metadata:{state:'completed'}});
 assert.deepEqual(r.quotes,[official.id,final.id,early.id]);
});
test('browser-only early winner is quoted even without official supplementation',async()=>{
 const winner=row('1',5,{earlyOnly:true});
 const r=await run({rows:[winner,row('2',10)],exhausted:true},{rows:[],metadata:{state:'failed'}});
 assert.deepEqual(r.quotes,[winner.id]);
 assert.deepEqual(r.claims,['winner-1']);
 assert.equal(r.report.publication.winner.state,'posted');
});
test('early-only winner does not bypass primary completion gate',async()=>{
 const r=await run({rows:[row('1',5,{earlyOnly:true})],exhausted:false},{rows:[],metadata:{state:'failed'}});
 assert.deepEqual(r.quotes,[]);
 assert.deepEqual(r.claims,[]);
});
test('official winner does not bypass primary completion gate',async()=>{
 const r=await run({rows:[],exhausted:false},{rows:[row('1',5,{source:'official'})],metadata:{state:'completed'}});
 assert.deepEqual(r.quotes,[]);
 assert.deepEqual(r.claims,[]);
});


test('winner text expands date and username; missing username uses stable ID',async()=>{
 const report={day,runId:'mock',paginationExhausted:true,ranking:[{rank:1,id:'1',userId:'11',username:'alice'},{rank:1,id:'2',userId:'22'}],publication:{winner:'disabled',top:'disabled'}};
 const sent=[];
 const ok=await publishWinners({...c,winnerText:'Winner ({date}) @{username}'},report,{quote:async(text,id,username)=>{sent.push([text,id,username]);return id;}},{today:day,claimFn:async()=>true,save:async()=>{}});
 assert.equal(ok,true);assert.deepEqual(sent,[['Winner ('+day+') @alice','1','alice'],['Winner ('+day+') @22','2',undefined]]);
});
