import {test} from 'node:test';
import assert from 'node:assert/strict';
import {buildExclusionQuery,exclusionIdentifier,officialPlan,supplementOfficial} from '../src/official-search.mjs';
import {settings} from '../src/settings.mjs';
import {EPOCH} from '../src/collector.mjs';

test('choose shorter valid identifier; IDs win ties',()=>{
 assert.equal(exclusionIdentifier({userId:'1234567890123456789',username:'short'}),'short');
 assert.equal(exclusionIdentifier({userId:'123',username:'long_name'}),'123');
 assert.equal(exclusionIdentifier({userId:'12345',username:'abcde'}),'12345');
 assert.equal(exclusionIdentifier({userId:'123456789012',username:'1234'}),'123456789012');
 assert.equal(exclusionIdentifier({userId:'123456789012',username:'bad name'}),'123456789012');
});
test('query uses each known user once, respects 512 chars, and never drops known IDs locally',()=>{
 const ranking=Array.from({length:80},(_,i)=>({userId:String(1000000000000000000n+BigInt(i)),username:'u_'+i,elapsedMs:i}));
 const plan=buildExclusionQuery('334',[...ranking,ranking[0]],20);
 assert.ok(plan.query.length<=512);
 assert.equal(plan.knownIds.size,80);
 assert.equal(plan.excluded.length+plan.omitted,80);
 assert.ok(plan.query.includes(' -from:u_0'));
});
test('ambiguous handles use stable IDs',()=>{
 const q=buildExclusionQuery('334',[{userId:'123456789',username:'Same',elapsedMs:1},{userId:'987654321',username:'same',elapsedMs:2}],10).query;
 assert.ok(q.includes('-from:123456789')&&q.includes('-from:987654321'));
});
const target=Date.parse('2026-12-08T18:34:00Z'),cutoff=target+59999;
const id=(offset)=>((BigInt(target+offset)-EPOCH)<<22n).toString();
const report={participants:1,ranking:[{rank:1,userId:'1234567890123456789',username:'short',elapsedMs:334}]};
test('end time includes the boundary millisecond',()=>{
 const plan=officialPlan(report,target,cutoff,{keyword:'334',top:1});
 assert.equal(plan.endTime,'2026-12-08T18:34:01Z');
 assert.equal(plan.boundary,334);
});
test('paid supplement is off by default and handles short pages with next token',async()=>{
 assert.equal(settings({}).officialSearch,false);
 assert.equal(settings({X_OFFICIAL_SEARCH_ENABLED:'true'}).officialSearch,true);
 let calls=0;
 const result=await supplementOfficial(report,target,cutoff,{keyword:'334',top:1},{token:'dummy',fetcher:async url=>{
  calls++;
  assert.ok(url.searchParams.get('query').includes('-from:short'));
  assert.equal(url.searchParams.get('max_results'),'30');
  assert.equal(url.searchParams.get('expansions'),null);
  const posts=calls===1?[{id:id(100),author_id:report.ranking[0].userId,text:'334'}]:[{id:id(123),author_id:'987',text:'334'},{id:id(700),author_id:'654',text:'334'}];
  if(calls===2)assert.equal(url.searchParams.get('next_token'),'next');
  return {ok:true,json:async()=>({data:posts,meta:{result_count:posts.length,...(calls===1?{next_token:'next'}:{})}})};
 }});
 assert.equal(result.received,3);
 assert.equal(result.rows.length,1);
 assert.equal(result.rows[0].userId,'987');
});
test('page cap never reports partial official search as complete',async()=>{
 let calls=0;
 await assert.rejects(supplementOfficial(report,target,cutoff,{keyword:'334',top:1},{token:'dummy',fetcher:async()=>({ok:true,json:async()=>({meta:{result_count:0,next_token:String(++calls)}})})}),/page limit/);
 assert.equal(calls,3);
});
