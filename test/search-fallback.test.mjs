import {test} from 'node:test';
import assert from 'node:assert/strict';
import {searchWithFallback} from '../src/search-fallback.mjs';
import {mergeSearchRows} from '../src/early-search.mjs';
const p=(ids,exhausted=false)=>({rows:ids.map(id=>({id})),pages:1,exhausted,reason:exhausted?null:'incomplete'});
test('complete browser including empty search never falls back',async()=>{
 for(const ids of [[],['1']]){
  const result=await searchWithFallback({browser:async()=>p(ids,true),android:async()=>{throw Error('not called')}});
  assert.deepEqual(result,p(ids,true));
 }
});
test('failed browser switches to Android and preserves unique prior posts',async()=>{
 const states=[],checkpoints=[];
 const result=await searchWithFallback({browser:async({onPage})=>{await onPage(p(['1','2']));throw Error('transport');},
 android:async({onPage})=>{await onPage(p(['2','3']));return p(['2','3'],true);},
 onPage:async x=>checkpoints.push(x),onFallback:async x=>states.push(x.state)});
 assert.equal(result.exhausted,true);
 assert.deepEqual(result.rows,[{id:'1',earlyOnly:true},{id:'2',earlyOnly:false},{id:'3',earlyOnly:false}]);
 assert.deepEqual(mergeSearchRows([{id:'4'}],result.rows).map(r=>r.earlyOnly),[true,true,false,false]);
 assert.deepEqual(states,['started','completed']);assert.equal(checkpoints.length,2);
});
test('failed fallback preserves partial rows and suppresses completion',async()=>{
 const result=await searchWithFallback({browser:async()=>p(['1']),android:async({onPage})=>{await onPage(p(['2']));throw Error('private secret');}});
 assert.equal(result.exhausted,false);assert.deepEqual(result.rows.map(x=>x.id),['1','2']);assert.ok(!JSON.stringify(result).includes('private secret'));
});
test('access restrictions or clock failure do not trigger fallback',async()=>{
 for(const diagnostic of [{httpStatus:401},{httpStatus:403},{httpStatus:429},{kind:'challenge-error'},{kind:'clock-error'}]){
  const result=await searchWithFallback({browser:async()=>({...p([]),diagnostic}),android:async()=>{throw Error('not called')}});
  assert.equal(result.diagnostic,diagnostic);
 }
});
test('access restriction reported before interrupted stream is preserved',async()=>{
 const result=await searchWithFallback({browser:async({onStatus})=>{onStatus({kind:'access-error',httpStatus:403});throw Error('interrupted');},android:async()=>{throw Error('not called')}});
 assert.equal(result.diagnostic.httpStatus,403);
});
