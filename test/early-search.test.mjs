import {test} from 'node:test';
import assert from 'node:assert/strict';
import {settings} from '../src/settings.mjs';
import {earlySearchAt,mergeSearchRows} from '../src/early-search.mjs';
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
test('early-only winner is quoted after successful final search',async()=>{
 const report={day:'2026-12-07',mode:'live',runId:'run',paginationExhausted:true,ranking:[{rank:1,id:'1',userId:'2',earlyOnly:true}]};
 const quotes=[];
 const ok=await publishWinners({publish:true,timezone:'Asia/Tokyo',winnerText:'Winner'},report,{quote:async(text,id)=>{quotes.push(id);return '3';}},{today:report.day,checkPost:async()=> 'available',save:async()=>{},claimFn:async()=>true});
 assert.equal(ok,true);assert.deepEqual(quotes,['1']);assert.equal(report.publication.winner.state,'posted');
});
