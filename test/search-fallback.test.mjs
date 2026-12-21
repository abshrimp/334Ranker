import {test} from 'node:test';
import assert from 'node:assert/strict';
import {searchWithFallback} from '../src/search-fallback.mjs';
import {mergeSearchRows} from '../src/early-search.mjs';
const p=(ids,exhausted=false)=>({rows:ids.map(id=>({id})),pages:1,exhausted,reason:exhausted?null:'incomplete'});
test('complete browser including empty search never falls back',async()=>{
 for(const ids of [[],['1']]){
  const result=await searchWithFallback({env:{X_SEARCH_ANDROID_FALLBACK:'true'},browser:async()=>p(ids,true),android:async()=>{throw Error('not called')}});
  assert.deepEqual(result,p(ids,true));
 }
});
test('failed browser switches to Android and preserves unique prior posts',async()=>{
 const states=[],checkpoints=[];
 const result=await searchWithFallback({env:{X_SEARCH_ANDROID_FALLBACK:'true'},browser:async({onPage})=>{await onPage(p(['1','2']));throw Error('transport');},
 android:async({onPage})=>{await onPage(p(['2','3']));return p(['2','3'],true);},
 onPage:async x=>checkpoints.push(x),onFallback:async x=>states.push(x.state)});
 assert.equal(result.exhausted,true);
 assert.deepEqual(result.rows,[{id:'1',earlyOnly:true},{id:'2',earlyOnly:false},{id:'3',earlyOnly:false}]);
 assert.deepEqual(mergeSearchRows([{id:'4'}],result.rows).map(r=>r.earlyOnly),[true,true,false,false]);
 assert.deepEqual(states,['started','completed']);assert.equal(checkpoints.length,2);
});
test('failed fallback preserves partial rows and suppresses completion',async()=>{
 const result=await searchWithFallback({env:{X_SEARCH_ANDROID_FALLBACK:'true'},browser:async()=>p(['1']),android:async({onPage})=>{await onPage(p(['2']));throw Error('private secret');}});
 assert.equal(result.exhausted,false);assert.deepEqual(result.rows.map(x=>x.id),['1','2']);assert.ok(!JSON.stringify(result).includes('private secret'));
});
test('access restrictions or clock failure do not trigger fallback',async()=>{
 for(const diagnostic of [{httpStatus:401},{httpStatus:403},{httpStatus:429},{kind:'session-error'},{kind:'session-error',detail:'account-verification'},{kind:'session-error',detail:'browser-login-required',httpStatus:401},{kind:'challenge-error'},{kind:'clock-error'}]){
  const result=await searchWithFallback({env:{X_SEARCH_ANDROID_FALLBACK:'true'},browser:async()=>({...p([]),diagnostic}),android:async()=>{throw Error('not called')}});
  assert.equal(result.diagnostic,diagnostic);
 }
});
test('access restriction reported before interrupted stream is preserved',async()=>{
 const result=await searchWithFallback({env:{X_SEARCH_ANDROID_FALLBACK:'true'},browser:async({onStatus})=>{onStatus({kind:'access-error',httpStatus:403});throw Error('interrupted');},android:async()=>{throw Error('not called')}});
 assert.equal(result.diagnostic.httpStatus,403);
});

test('incomplete pagination switches to Android and keeps prior rows',async()=>{
 for(const browserResult of [
  {...p(['1']),reason:'scroll-cap-or-unconfirmed-end'},
  {...p(['1']),reason:'no-new-posts',diagnostic:{kind:'incomplete-search-error'}},
  {...p(['1']),reason:'search-time-limit',diagnostic:{kind:'incomplete-search-error'}}
 ]){
  let called=false;
  const result=await searchWithFallback({env:{X_SEARCH_ANDROID_FALLBACK:'true'},browser:async()=>browserResult,android:async()=>{called=true;return p(['2'],true);}});
  assert.equal(called,true);assert.equal(result.exhausted,true);assert.deepEqual(result.rows.map(r=>r.id),['1','2']);
 }
});

test('browser-specific session failures switch to Android',async()=>{
 for(const detail of ['browser-login-required','browser-session-unconfirmed','browser-profile-missing']){
  let called=false;
  const result=await searchWithFallback({env:{X_SEARCH_ANDROID_FALLBACK:'true'},browser:async({onStatus})=>{onStatus({code:'session-error',detail});return {...p([]),diagnostic:{kind:'session-error',detail}};},android:async()=>{called=true;return p(['2'],true);}});
  assert.equal(called,true);assert.equal(result.exhausted,true);
 }
});

test('disabled Android fallback preserves incomplete browser result',async()=>{
 const browserResult=p(['1']);const states=[];let called=false;
 const result=await searchWithFallback({env:{X_SEARCH_ANDROID_FALLBACK:'false'},browser:async()=>browserResult,android:async()=>{called=true;return p(['2'],true);},onFallback:async x=>states.push(x)});
 assert.equal(called,false);assert.deepEqual(result,browserResult);assert.equal(states[0].reason,'android-disabled');
});
test('explicitly enabled Android fallback runs after incomplete browser search',async()=>{
 let called=false;
 const result=await searchWithFallback({env:{X_SEARCH_ANDROID_FALLBACK:'true'},browser:async()=>p([]),android:async()=>{called=true;return p(['2'],true);}});
 assert.equal(called,true);assert.equal(result.exhausted,true);
});
