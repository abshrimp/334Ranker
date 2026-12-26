import {test} from 'node:test';
import assert from 'node:assert/strict';
import {buildExclusionQuery,exclusionIdentifier,officialPlan,supplementOfficial,checkEarlyOfficial,applyOfficialSupplement,recoverOfficial,warnOfficialFallback} from '../src/official-search.mjs';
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
test('end time covers the entire target second regardless of provisional ranking',()=>{
 const plan=officialPlan(report,target,cutoff,{keyword:'334',top:1});
 assert.equal(plan.endTime,'2026-12-08T18:34:01Z');
 assert.equal(plan.startTime,'2026-12-08T18:34:00Z');
 assert.equal(plan.boundary,999);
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
  const posts=calls===1?[{id:id(100),author_id:report.ranking[0].userId,text:'334'}]:[{id:id(123),author_id:'987',text:'334'},{id:id(1000),author_id:'654',text:'334'}];
  if(calls===2)assert.equal(url.searchParams.get('next_token'),'next');
  return {ok:true,json:async()=>({data:posts,meta:{result_count:posts.length,...(calls===1?{next_token:'next'}:{})}})};
 }});
 assert.equal(result.received,3);
 assert.equal(result.rows.length,1);
 assert.equal(result.rows[0].userId,'987');
});
test('page cap never reports partial official search as complete',async()=>{
 let calls=0;
 const result=await supplementOfficial(report,target,cutoff,{keyword:'334',top:1},{token:'dummy',fetcher:async()=>({ok:true,json:async()=>({meta:{result_count:0,next_token:String(++calls)}})})});
 assert.equal(result.exhausted,false);assert.match(result.reason,/page limit/);assert.equal(result.pages,3);
 assert.equal(calls,3);
});

test('all exclusions ordered by chosen identifier length, not ranking or timestamp',()=>{
 const plan=buildExclusionQuery('334',[
  {userId:'1234567890123456789',username:'long_name',elapsedMs:0},
  {userId:'123',username:'longer',elapsedMs:2000},
  {userId:'9876543210987654321',username:'xy',elapsedMs:5000}
 ]);
 assert.equal(plan.query,'"334" -is:retweet -from:xy -from:123 -from:long_name');
});
test('early supplement waits for index delay; errors are captured, not thrown',async()=>{
 const calls=[];
 const result=await checkEarlyOfficial(report,target,cutoff,{keyword:'334'},{wait:async at=>calls.push(at),run:async snapshot=>{assert.equal(snapshot,report);return {rows:[],pages:1};}});
 assert.deepEqual(calls,[target+11000]);
 assert.equal(result.metadata.state,'completed');
 const failure=await checkEarlyOfficial(report,target,cutoff,{},{run:async()=>{throw Error('test failure')}});
 assert.equal(failure.metadata.state,'failed');
});
test('configured cap permits pagination beyond three pages',async()=>{
 let calls=0;
 const result=await supplementOfficial(report,target,cutoff,{keyword:'334',officialMaxPages:5},{token:'dummy',fetcher:async()=>({ok:true,json:async()=>({meta:{result_count:0,...(++calls<5?{next_token:String(calls)}:{})}})})});
 assert.equal(result.pages,5);
 assert.equal(settings({X_OFFICIAL_SEARCH_MAX_PAGES:'5'}).officialMaxPages,5);
});

test('optional official failure leaves primary completion, rows and reason unchanged',()=>{
 const failed={rows:[],metadata:{state:'failed',reason:'HTTP 503'}};
 for(const exhausted of [true,false]){
  const primary={rows:[{id:'1',userId:'123'}],pages:1,exhausted,reason:exhausted?null:'page-cap'};
  assert.equal(applyOfficialSupplement(primary,failed),primary);
 }
});
test('official success merges rows without changing primary completeness or quote safeguard',()=>{
 const official={rows:[{id:'1',userId:'123',source:'official'},{id:'2',userId:'456',source:'official'}],metadata:{state:'completed'}};
 for(const exhausted of [true,false]){
  const primary={rows:[{id:'1',userId:'123',username:'example'}],pages:1,exhausted,reason:exhausted?null:'page-cap'};
  const combined=applyOfficialSupplement(primary,official);
  assert.equal(combined.exhausted,exhausted);
  assert.equal(combined.reason,primary.reason);
  assert.equal(combined.rows.length,2);
  assert.equal(combined.rows.find(r=>r.id==='1').earlyOnly,false);
  assert.equal(combined.rows.find(r=>r.id==='2').earlyOnly,true);
 }
});

test('retain validated pages when a later page fails or contains invalid data',async()=>{
 for(const later of [{ok:false,status:503},{ok:true,json:async()=>({data:[{id:id(200),author_id:'654',text:'334'},{id:'invalid',author_id:'999',text:'334'}],meta:{result_count:2}})}]){
  let calls=0;
  const result=await checkEarlyOfficial(report,target,cutoff,{keyword:'334'},{run:(snapshot,at,end,config)=>supplementOfficial(snapshot,at,end,{...config,readAttempts:1},{token:'dummy',fetcher:async()=>++calls===1?{ok:true,json:async()=>({data:[{id:id(100),author_id:'987',text:'334'}],meta:{result_count:1,next_token:'next'}})}:later})});
  assert.equal(result.metadata.state,'partial');
  assert.equal(result.metadata.pages,1);
  assert.deepEqual(result.rows.map(r=>r.userId),['987']);
  for(const exhausted of [true,false]){
   const merged=applyOfficialSupplement({rows:[],exhausted},result);
   assert.equal(merged.exhausted,exhausted);
   assert.equal(merged.rows.length,1);
  }
 }
});

test('retry transient official read on same page, retain counts and never expose token',async()=>{
 const calls=[],logs=[],delays=[];
 const result=await supplementOfficial(report,target,cutoff,{keyword:'334',readAttempts:3},{token:'secret-test-token',wait:async ms=>delays.push(ms),log:m=>logs.push(m),fetcher:async url=>{
  calls.push(url.href);
  if(calls.length===1)return {ok:false,status:503,headers:{get:()=>null}};
  if(calls.length===2)throw new TypeError('private detail');
  return {ok:true,status:200,json:async()=>({data:[{id:id(123),author_id:'987',text:'334'}],meta:{result_count:1}})};
 }});
 assert.equal(result.exhausted,true);
 assert.equal(result.requests,3);assert.equal(result.pages,1);assert.equal(result.rows.length,1);
 assert.equal(new Set(calls).size,1);assert.deepEqual(delays,[1000,2000]);
 assert.ok(logs.some(m=>m.includes('HTTP 503')));assert.ok(logs.some(m=>m.includes('retry 3/3')));
 assert.ok(!logs.join(' ').includes('secret-test-token'));assert.ok(!logs.join(' ').includes('private detail'));
});
test('official access, quota and invalid-request responses are not retried',async()=>{
 for(const status of [400,401,402,403,429]){
  let calls=0;
  const result=await supplementOfficial(report,target,cutoff,{keyword:'334',readAttempts:3},{token:'dummy',wait:async()=>assert.fail('must not retry'),fetcher:async()=>{calls++;return {ok:false,status};}});
  assert.equal(calls,1);assert.equal(result.exhausted,false);assert.equal(result.requests,1);assert.equal(result.pages,0);
 }
});

test('full-window recovery uses one-second windows and does not exclude known users',async()=>{
 const primary={rows:[{id:id(100),userId:'123'}],pages:1,exhausted:false};
 const windows=[];
 const recovery=await recoverOfficial(primary,target,cutoff,{keyword:'334'},{run:async(report,at,end,c,options)=>{
  assert.equal(options.fullWindow,true);assert.deepEqual(report.ranking,[]);
  return supplementOfficial(report,at,end,c,{...options,token:'dummy',fetcher:async url=>{
   const start=Date.parse(url.searchParams.get('start_time'));
   const end=Date.parse(url.searchParams.get('end_time'));
   windows.push(start);assert.equal(end-start,1000);
   assert.equal(url.searchParams.get('query'),'"334" -is:retweet');
   const data=start===target+59000?[{id:id(59000),author_id:'123',text:'334'}]:[];
   return {ok:true,json:async()=>({data,meta:{result_count:data.length}})};
  }});
 }});
 assert.equal(windows.length,60);
 assert.equal(windows[0],target);assert.equal(windows.at(-1),target+59000);
 assert.equal(recovery.result.exhausted,true);assert.equal(recovery.result.rows.length,2);
 assert.equal(recovery.metadata.completedSeconds,60);
});

test('recovery stops after completing the qualifying second, counting distinct users',async()=>{
 const calls=[];
 const recovery=await recoverOfficial({rows:[],pages:0,exhausted:false},target,cutoff,{keyword:'334'},{run:(report,at,end,c,options)=>supplementOfficial(report,at,end,c,{...options,token:'dummy',fetcher:async url=>{
  const second=(Date.parse(url.searchParams.get('start_time'))-target)/1000;
  const cursor=url.searchParams.get('next_token');calls.push([second,cursor]);
  let data,next;
  if(second===0)data=Array.from({length:29},(_,i)=>({id:id(i),author_id:String(i+1),text:'334'}));
  else if(!cursor){data=[{id:id(1001),author_id:'1',text:'334'},{id:id(1002),author_id:'30',text:'334'},{id:id(999),author_id:'50',text:'334'}];next='more';}
  else data=[{id:id(1003),author_id:'31',text:'334'},{id:id(2000),author_id:'51',text:'334'}];
  return {ok:true,json:async()=>({data,meta:{result_count:data.length,...(next?{next_token:next}:{})}})};
 }})});
 assert.deepEqual(calls,[[0,null],[1,null],[1,'more']]);
 assert.equal(recovery.result.exhausted,false);
 assert.equal(recovery.result.limitReached,true);
 assert.equal(recovery.result.reason,'participant-limit-reached');
 assert.equal(recovery.metadata.state,'limited');
 assert.equal(recovery.metadata.participants,31);
 assert.equal(recovery.metadata.completedSeconds,2);
 assert.equal(recovery.result.rows.length,32);
});

test('recovery fails closed on an unfinished qualifying second',async()=>{
 let calls=0;
 const result=await supplementOfficial({ranking:[]},target,cutoff,{keyword:'334',readAttempts:1},{fullWindow:true,token:'dummy',fetcher:async()=>{
  if(++calls===2)return {ok:false,status:429};
  const data=Array.from({length:30},(_,i)=>({id:id(i),author_id:String(i+1),text:'334'}));
  return {ok:true,json:async()=>({data,meta:{result_count:data.length,next_token:'next'}})};
 }});
 assert.equal(calls,2);assert.equal(result.participants,30);
 assert.equal(result.completedSeconds,0);assert.equal(result.exhausted,false);assert.notEqual(result.limitReached,true);
});

test('partial official recovery cannot finalize ranking',async()=>{
 const primary={rows:[],pages:1,exhausted:false};
 const recovery=await recoverOfficial(primary,target,cutoff,{},{run:async()=>({rows:[],pages:1,exhausted:false,reason:'page cap'})});
 assert.equal(recovery.result.exhausted,false);assert.equal(recovery.metadata.state,'partial');
});
test('Discord warning failure is nonfatal',async()=>{
 assert.equal(await warnOfficialFallback('2026-12-09',{url:'https://example.com',fetcher:async()=>{throw Error('network');}}),false);
 assert.equal(await warnOfficialFallback('2026-12-09',{url:'https://example.com',fetcher:async(_url,options)=>{assert.equal(options.method,'POST');return {ok:true};}}),true);
});

test('skipped early snapshot can supplement using final ranking exclusions for one second',async()=>{
 const finalReport={ranking:[
  {rank:1,userId:'1234567890123456789',username:'short',elapsedMs:0},
  {rank:2,userId:'9876543210123456789',username:'other',elapsedMs:100}
 ]};
 let requested=0;
 const result=await checkEarlyOfficial(finalReport,target,cutoff,{keyword:'334',readAttempts:1},{
  wait:async()=>{},
  run:(snapshot,at,end,c,options)=>supplementOfficial(snapshot,at,end,c,{
   ...options,token:'dummy',fetcher:async url=>{
    requested++;
    assert.equal(url.searchParams.get('start_time'),'2026-12-08T18:34:00Z');
    assert.equal(url.searchParams.get('end_time'),'2026-12-08T18:34:01Z');
    const query=url.searchParams.get('query');
    assert.ok(query.includes('-from:short'));
    assert.ok(query.includes('-from:other'));
    return {ok:true,json:async()=>({data:[{id:id(234),author_id:'654',text:'334'}],meta:{result_count:1}})};
   }
  })
 });
 assert.equal(requested,1);
 assert.equal(result.metadata.state,'completed');
 assert.equal(result.rows.length,1);
 assert.equal(result.rows[0].userId,'654');
});

test('38 users in second zero use only two pages and do not query second one',async()=>{
 const calls=[];
 const result=await supplementOfficial({ranking:[]},target,cutoff,{keyword:'334'},{fullWindow:true,token:'dummy',fetcher:async url=>{
  assert.equal(Date.parse(url.searchParams.get('start_time')),target);
  const cursor=url.searchParams.get('next_token');calls.push(cursor);
  const start=cursor?30:0,count=cursor?8:30;
  const data=Array.from({length:count},(_,i)=>({id:id(start+i),author_id:String(start+i+1),text:'334'}));
  return {ok:true,json:async()=>({data,meta:{result_count:data.length,...(!cursor?{next_token:'p2'}:{})}})};
 }});
 assert.deepEqual(calls,[null,'p2']);assert.equal(result.participants,38);assert.equal(result.completedSeconds,1);assert.equal(result.limitReached,true);
});

import {rankLive,rankingReady,reuseFirstSecond} from '../src/live-ranking.mjs';
test('only completed first second with 30 distinct ranked users can replace recovery',()=>{
 const rows=Array.from({length:30},(_,i)=>({userId:String(i+1),id:id(970+i),text:'334'}));
 const report=()=>rankLive('test',rows,target,cutoff,{keyword:'334'});
 const meta={state:'completed',boundary:999,pages:1};
 const reused=reuseFirstSecond(report(),meta);
 assert.equal(reused.requests,0);
 assert.ok(rankingReady({...report(),rankingStatus:'final',rankingCoverage:'participant-limit',
  stopReason:reused.reason,metadata:{officialFallback:reused}}));
 for(const state of ['partial','failed','skipped'])assert.equal(reuseFirstSecond(report(),{...meta,state}),null);
 rows.push({...rows[0],id:id(1000)});
 assert.equal(reuseFirstSecond(report(),meta),null);
});
