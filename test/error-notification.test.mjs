import test from 'node:test';
import assert from 'node:assert/strict';
import {notifyError} from '../src/error-notification.mjs';
const day='2026-12-07';
const c={publish:true,mode:'live',errorText:'Error {date}',testPrefix:'[TEST] '};
const report={day,mode:'live',runId:'run-1',publication:{top:{state:'skipped',reason:'incomplete-search'}}};
function mocks({allowed=true,fail=false}={}){
 const calls=[];
 return {calls,opts:{today:day,claimFn:async(_c,d,kind,id)=>{calls.push(['claim',d,kind,id]);return allowed;},makePublisher:()=>({post:async(text)=>{calls.push(['post',text]);if(fail)throw Object.assign(Error('private detail'),{bufferId:'buffer-1'});return '123';}}),record:async s=>calls.push(['record',s.state])}};
}
test('search/render/missing checkpoint errors post one configurable notice',async()=>{
 for(const top of [undefined,{state:'skipped',reason:'incomplete-search'},{state:'skipped',reason:'render-failed'},{state:'review_required',bufferId:'b'}]){
  const {calls,opts}=mocks();
  const result=await notifyError(c,{...report,publication:{top}},opts);
  assert.deepEqual(result,{state:'posted',id:'123'});
  assert.deepEqual(calls,[['claim',day,'error','run-1'],['record','reserved'],['post','Error '+day],['record','posted']]);
 }
});
test('confirmed image, prior reservation, disabled posting and old date do not post',async()=>{
 for(const [config,r,today] of [[c,{...report,publication:{top:{state:'posted',id:'1'}}},day],[c,{...report,publication:{top:'already-claimed'}},day],[{...c,publish:false},report,day],[c,report,'2026-12-08']]){
  const {calls,opts}=mocks();assert.equal((await notifyError(config,r,{...opts,today})).state,'skipped');assert.equal(calls.length,1);
 }
});
test('duplicate reservation and ambiguous Buffer response are never retried',async()=>{
 let m=mocks({allowed:false});assert.equal((await notifyError(c,report,m.opts)).state,'already-claimed');assert.ok(!m.calls.some(x=>x[0]==='post'));
 m=mocks({fail:true});assert.deepEqual(await notifyError(c,report,m.opts),{state:'review_required',bufferId:'buffer-1'});assert.equal(m.calls.filter(x=>x[0]==='post').length,1);
});
test('test publication requires explicit opt-in and keeps prefix and scope',async()=>{
 const r={...report,mode:'test',claimScope:'test-run',testPublishRequested:true};
 let m=mocks();assert.equal((await notifyError({...c,mode:'test',testPublish:false},r,m.opts)).state,'skipped');
 m=mocks();assert.equal((await notifyError({...c,mode:'test',testPublish:true},r,m.opts)).state,'posted');assert.ok(m.calls.some(x=>x[0]==='post'&&x[1]==='[TEST] Error '+day));
});
