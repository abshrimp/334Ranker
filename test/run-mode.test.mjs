import {test} from 'node:test';
import assert from 'node:assert/strict';
import {settings,liveQuery} from '../src/settings.mjs';
import {selectRun,isolateTest} from '../src/run-mode.mjs';
const c=settings({}), now=Date.parse('2026-12-07T02:00:00+09:00');
test('blank date uses today JST for test and live; test skips waits after the window',()=>{
 const late=Date.parse('2026-12-07T03:35:01+09:00');
 for(const mode of ['test','live']){
  const r=selectRun(c,[''],{RUN_MODE:mode},late);
  assert.equal(r.day,'2026-12-07');assert.equal(r.replay,mode==='test');
  assert.equal(r.target,Date.parse('2026-12-07T03:34:00.000+09:00'));
  assert.equal(r.scheduled,late);
  assert.equal(r.cutoff,Date.parse('2026-12-07T03:34:59.999+09:00'));
 }
 assert.throws(()=>selectRun(c,[],{RUN_MODE:'test'},now),/has not ended/);
});
test('explicit historical date and JST year rollover',()=>{
 assert.equal(selectRun(c,['--test','2026-12-05'],{},now).day,'2026-12-05');
 assert.equal(selectRun(c,['--test'],{},Date.parse('2027-01-01T04:00:00+09:00')).day,'2027-01-01');
 assert.equal(selectRun(c,[],{RUN_MODE:'live'},Date.parse('2026-12-31T15:00:00Z')).day,'2027-01-01');
});
test('test today after target is a fixed replay; unfinished window is rejected',()=>{
 assert.throws(()=>selectRun(c,['--test','2026-12-07'],{},now),/has not ended/);
 assert.throws(()=>selectRun(c,['--test','2026-12-07'],{},Date.parse('2026-12-07T03:35:00.999+09:00')),/has not ended/);
 assert.equal(selectRun(c,['--test','2026-12-07'],{},Date.parse('2026-12-07T03:35:01+09:00')).replay,true);
});
test('test defaults to no posting but keeps receiver configuration',()=>{
 const conf=settings({PUBLISH_ENABLED:'true',RESULT_SERVER_URL:'https://example.test',RESULT_SERVER_TOKEN:'test'});
 isolateTest(conf,'test');assert.equal(conf.publish,false);assert.equal(conf.receiver,'https://example.test');assert.equal(conf.token,'test');
});
test('scheduled live stays on current JST date, with normal waiting and settings',()=>{
 const conf=settings({PUBLISH_ENABLED:'true',RESULT_SERVER_URL:'https://example.test'});
 const r=selectRun(conf,[],{RUN_MODE:'live'},now);assert.equal(r.day,'2026-12-07');assert.equal(r.replay,false);
 isolateTest(conf,r.mode);assert.equal(conf.publish,true);assert.equal(conf.receiver,'https://example.test');
});
test('finalization of test report delivers but does not publish without opt-in',async()=>{
 const {finalize}=await import('../src/finalize.mjs');
 const fs=await import('node:fs/promises');const os=await import('node:os');const path=await import('node:path');
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'334-test-mode-'));
 try{
  const conf={...settings({PUBLISH_ENABLED:'true',RESULT_SERVER_URL:'https://example.test',RESULT_SERVER_TOKEN:'test'}),output:dir};
  const report={mode:'test',day:'2026-12-07',ranking:[{id:'1',rank:1,userId:'1'}],paginationExhausted:true,runId:'test'};
  let calls=0;
  const result=await finalize(report,conf,{today:report.day,renderFn:async()=>({data:Buffer.from('png'),png:'mock.png'}),makePublisher:async()=>{calls++;throw Error('unexpected publisher')},deliverFn:async(conf,report)=>{assert.equal(conf.mode,'test');assert.equal(report.mode,'test');calls++;}});
  assert.equal(result.failed,false);assert.equal(calls,1);assert.equal(report.delivery.state,'stored');assert.equal(report.publication.top,'disabled');
 }finally{await fs.rm(dir,{recursive:true,force:true});}
});

test('test opt-in independent of live switch and not re-enabled after suppression',()=>{
 const conf=settings({TEST_PUBLISH_ENABLED:'true',PUBLISH_ENABLED:'false'});
 isolateTest(conf,'test',{initial:true});assert.equal(conf.publish,true);
 conf.publish=false;isolateTest(conf,'test');assert.equal(conf.publish,false);
});
test('test opt-in permits historical image post and isolates claim scope',async()=>{
 const {finalize}=await import('../src/finalize.mjs');
 const fs=await import('node:fs/promises');const os=await import('node:os');const path=await import('node:path');
 const output=await fs.mkdtemp(path.join(os.tmpdir(),'334-test-post-'));
 try{
  const conf=isolateTest({...settings({TEST_PUBLISH_ENABLED:'true',RESULT_SERVER_URL:'https://example.test',RESULT_SERVER_TOKEN:'test'}),output},'test',{initial:true});
  const report={mode:'test',day:'2026-12-06',ranking:[{id:'1',rank:1,userId:'1'}],paginationExhausted:true,runId:'test-1',claimScope:'github-123',testPublishRequested:true,publication:{winner:'disabled',top:'disabled'}};
  let posts=0,deliveries=0;
  const result=await finalize(report,conf,{today:'2026-12-07',renderFn:async()=>({data:Buffer.from('png'),png:'mock.png'}),publisher:{upload:async()=> '5',post:async(text,id)=>{assert.equal(text,"[TEST] Today's top 30");assert.equal(id,'5');posts++;return '6'}},claimFn:async(c)=>{assert.equal(c.mode,'test');assert.equal(c.claimScope,'github-123');return true},deliverFn:async()=>{deliveries++;}});
  assert.equal(result.failed,false);assert.equal(posts,1);assert.equal(deliveries,1);
  report.testPublishRequested=false;report.publication.top='disabled';
  await finalize(report,conf,{today:'2026-12-07',renderFn:async()=>({data:Buffer.from('png'),png:'mock.png'}),makePublisher:async()=>assert.fail('must not publish'),deliverFn:async()=>{}});
 }finally{await fs.rm(output,{recursive:true,force:true});}
});
test('test without receiver records failure but still renders',async()=>{
 const {finalize}=await import('../src/finalize.mjs');const fs=await import('node:fs/promises');const os=await import('node:os');const path=await import('node:path');
 const output=await fs.mkdtemp(path.join(os.tmpdir(),'334-test-delivery-'));
 try{const report={mode:'test',day:'2026-12-06',ranking:[],paginationExhausted:true,runId:'test'};const result=await finalize(report,{...settings({}),output},{renderFn:async()=>({data:Buffer.from('png'),png:'mock.png'})});assert.equal(result.failed,true);assert.equal(report.delivery.state,'failed');assert.equal(report.render.state,'ready');}finally{await fs.rm(output,{recursive:true,force:true});}
});

test('live delays and historical replays preserve the same fixed cutoff',()=>{
 const date='2026-12-07',late=Date.parse(date+'T03:36:00+09:00');
 const live=selectRun(c,[date],{RUN_MODE:'live'},late),replay=selectRun(c,['--test',date],{},late);
 assert.equal(live.scheduled,Date.parse(date+'T03:35:01.000+09:00'));
 assert.equal(live.cutoff,Date.parse(date+'T03:34:59.999+09:00'));
 assert.equal(replay.cutoff,live.cutoff);
 assert.throws(()=>selectRun(settings({SEARCH_WAIT_MS:'10000'}),[date],{RUN_MODE:'live'},late),/SEARCH_WAIT_MS must be greater/);
 const custom=selectRun(settings({SEARCH_WAIT_MS:'8000',SEARCH_END_OFFSET_MS:'6999'}),[date],{RUN_MODE:'live'},late);
 assert.equal(custom.cutoff,custom.target+6999);assert.equal(custom.scheduled,custom.target+8000);
});

test('removed or unknown options fail instead of silently starting a full run',()=>{assert.throws(()=>selectRun(c,['--collect-only'],{},now),/Unknown command-line option/);});

test('live and replay searches use the same bounded query even when execution is delayed',()=>{
 const date='2026-12-07',late=Date.parse(date+'T17:28:00+09:00');
 const expected='"334" since_time:1796582039 -filter:retweets until_time:1796582100';
 for(const mode of ['live','test']){
  const r=selectRun(c,[date],{RUN_MODE:mode},late);
  assert.equal(liveQuery(r.target,c),expected);
 }
 const custom=settings({TARGET_TIME:'03:34:00.123',SEARCH_END_OFFSET_MS:'1500'});
 const r=selectRun(custom,[date],{RUN_MODE:'live'},late);
 assert.equal(liveQuery(r.target,custom),'"334" since_time:1796582039 -filter:retweets until_time:1796582042');
});
