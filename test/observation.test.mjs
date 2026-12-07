import {test} from 'node:test';
import assert from 'node:assert/strict';
import {notifyObservation} from '../src/observation.mjs';
import {settings,targetFor} from '../src/settings.mjs';
const c=settings({PUBLISH_ENABLED:'true',OBSERVATION_BEFORE_SECONDS:'75'}),day='2026-03-01',target=targetFor(day,c);
const report={day,mode:'live',runId:'test'};
test('waits for configured offset and substitutes target date',async()=>{
 let time=target-600000;const calls=[];
 const result=await notifyObservation(c,report,target,{now:()=>time,wait:async t=>{assert.equal(t,target-75000);time=t;},claimFn:async(_,d,k,id)=>{calls.push([d,k,id]);return true;},makePublisher:()=>({post:async text=>{calls.push(text);return '123';}})});
 assert.deepEqual(calls,[[day,'observation','test'],'334観測中 (2026/03/01)']);
 assert.deepEqual(result,{state:'posted',id:'123'});
});
test('test, disabled, late and duplicate runs do not post',async()=>{
 const deps={now:()=>target-1000,wait:async()=>{},claimFn:async()=>false,makePublisher:()=>({post:async()=>assert.fail('unexpected post')})};
 assert.equal((await notifyObservation(c,{...report,mode:'test'},target,deps)).state,'skipped');
 assert.equal((await notifyObservation({...c,observationBeforeSeconds:0},report,target,deps)).state,'skipped');
 assert.equal((await notifyObservation(c,report,target,{...deps,now:()=>target})).state,'skipped');
 assert.equal((await notifyObservation(c,report,target,deps)).state,'already-claimed');
});
test('late claim prevents post; ambiguous post is not retried',async()=>{
 let time=target-1000,calls=0;const deps={now:()=>time,wait:async()=>{},makePublisher:()=>({post:async()=>{calls++;throw Object.assign(Error('uncertain'),{bufferId:'buf'});}})};
 assert.equal((await notifyObservation(c,report,target,{...deps,claimFn:async()=>{time=target;return true;}})).state,'skipped');
 time=target-1000;
 assert.deepEqual(await notifyObservation(c,report,target,{...deps,claimFn:async()=>true}),{state:'review_required',bufferId:'buf'});
 assert.equal(calls,1);
});

test('observation defaults to 120 seconds before target',()=>{assert.equal(settings({}).observationBeforeSeconds,120);});
