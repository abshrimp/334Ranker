import {test} from 'node:test';
import assert from 'node:assert/strict';
import {settings} from '../src/settings.mjs';
import {earlySearchAt,mergeSearchRows,validEarlySnapshot} from '../src/early-search.mjs';
import {publishWinners} from '../src/winners.mjs';
const target=1000000,scheduled=target+61000;
test('early snapshot defaults to 3 seconds and is disabled for historical or late runs',()=>{
 const c=settings({});
 assert.equal(earlySearchAt(c,{target,scheduled,replay:false},target-120000),target+3000);
 assert.equal(earlySearchAt(c,{target,scheduled,replay:true},target),null);
 assert.equal(earlySearchAt(c,{target,scheduled,replay:false},target+3001),null);
 assert.equal(earlySearchAt(settings({EARLY_SEARCH_WAIT_MS:'0'}),{target,scheduled,replay:false},target),null);
 assert.equal(earlySearchAt(settings({EARLY_SEARCH_WAIT_MS:'61000'}),{target,scheduled,replay:false},target),null);
});
test('merge by post ID and prefer latest visible data',()=>{
 assert.deepEqual(mergeSearchRows([{id:'1',displayName:'old'},{id:'2'}],[{id:'1',displayName:'new'},{id:'3'}]),[
  {id:'1',displayName:'new',earlyOnly:false},{id:'2',earlyOnly:true},{id:'3',earlyOnly:false}]);
});
test('an intentional first-page result is valid, an interrupted result is not',()=>{
 assert.equal(validEarlySnapshot({pages:1,exhausted:false,reason:'scroll-cap-or-unconfirmed-end'}),true);
 assert.equal(validEarlySnapshot({pages:1,exhausted:false,reason:'x-search-failed'}),false);
 assert.equal(validEarlySnapshot({pages:0,exhausted:false}),false);
});
test('early-only winner is not automatically quoted',async()=>{
 const report={day:'2026-12-07',mode:'live',runId:'run',paginationExhausted:true,ranking:[{rank:1,id:'1',userId:'2',earlyOnly:true}]};
 const ok=await publishWinners({publish:true,timezone:'Asia/Tokyo'},report,{quote(){throw Error('must not quote')}},{today:report.day,save:async()=>{},claimFn:async()=>{throw Error('must not claim')}});
 assert.equal(ok,true);assert.equal(report.publication.winner.reason,'early-only-winners');
});
