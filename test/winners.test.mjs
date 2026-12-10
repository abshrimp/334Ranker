import {test} from 'node:test';
import assert from 'node:assert/strict';
import {publishWinners} from '../src/winners.mjs';
import {applyOfficialSupplement} from '../src/official-search.mjs';
import {rankLive} from '../src/live-ranking.mjs';
import {EPOCH} from '../src/collector.mjs';

const day='2026-12-09',target=Date.parse('2026-12-08T18:34:00Z');
const c={publish:true,winnerText:'Winner',timezone:'Asia/Tokyo',keyword:'334'};
const row=(userId,ms,fields={})=>({id:(((BigInt(target+ms)-EPOCH)<<22n)+BigInt(userId)).toString(),userId,text:'334',...fields});
async function run(primary,official,checkPost=async()=> 'available'){
 const combined=applyOfficialSupplement(primary,official);
 const report={...rankLive(day,combined.rows,target,target+59999,c),runId:'mock',paginationExhausted:combined.exhausted,publication:{winner:'disabled',top:'disabled'}};
 const quotes=[],claims=[];
 const ok=await publishWinners(c,report,{quote:async(text,id)=>{assert.equal(text,'Winner');quotes.push(id);return '123';}},{today:day,checkPost,claimFn:async(_,d,k)=>{assert.equal(d,day);claims.push(k);return true;},save:async()=>{}});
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

test('unavailable early winner retains rank but does not reserve quote; other tied winners continue',async()=>{
 const early=row('1',5,{earlyOnly:true}),final=row('2',5);
 const r=await run({rows:[early,final],exhausted:true},{rows:[],metadata:{state:'failed'}},async()=> 'unavailable');
 assert.equal(r.report.ranking[0].rank,1);
 assert.deepEqual(r.quotes,[final.id]);
 assert.deepEqual(r.claims,['winner-2']);
 assert.equal(r.report.publication.winner.items[0].reason,'source-unavailable');
 assert.equal(r.ok,true);
});
test('unavailable sole winner is skipped without failing the ranking',async()=>{
 const r=await run({rows:[row('1',5,{earlyOnly:true})],exhausted:true},{rows:[],metadata:{state:'failed'}},async()=> 'unavailable');
 assert.equal(r.report.publication.winner.state,'skipped');
 assert.equal(r.ok,true);assert.deepEqual(r.claims,[]);
});
test('uncertain availability still attempts the normal quote',async()=>{
 const early=row('1',5,{earlyOnly:true});
 const r=await run({rows:[early],exhausted:true},{rows:[],metadata:{state:'failed'}},async()=>{throw Error('timeout')});
 assert.deepEqual(r.quotes,[early.id]);
});
