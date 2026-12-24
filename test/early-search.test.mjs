import {test} from 'node:test';
import assert from 'node:assert/strict';
import {settings} from '../src/settings.mjs';
import {earlySearchAt,browserPreparationAt,mergeSearchRows} from '../src/early-search.mjs';
import {publishWinners} from '../src/winners.mjs';
const target=1000000,scheduled=target+61000;
test('early snapshot starts no earlier than 3 seconds and remains available until the deadline',()=>{
 const c=settings({});
 assert.equal(earlySearchAt(c,{target,scheduled,replay:false},target-120000),target+3000);
 assert.equal(earlySearchAt(c,{target,scheduled,replay:true},target),null);
 assert.equal(earlySearchAt(c,{target,scheduled,replay:false},target+3001),target+3000);
 assert.equal(earlySearchAt(c,{target,scheduled,replay:false},scheduled-1001),target+3000);
 assert.equal(earlySearchAt(c,{target,scheduled,replay:false},scheduled-1000),null);
 assert.equal(earlySearchAt(settings({EARLY_SEARCH_WAIT_MS:'60000'}),{target,scheduled,replay:false},target),null);
 assert.equal(earlySearchAt(settings({EARLY_SEARCH_WAIT_MS:'0'}),{target,scheduled,replay:false},target),null);
 assert.equal(earlySearchAt(settings({EARLY_SEARCH_WAIT_MS:'61000'}),{target,scheduled,replay:false},target),null);
});
test('SSH preparation randomizes within the inclusive 5–12 second lead window',()=>{
 const c=settings({}), run={target,scheduled,replay:false};
 for(const lead of [5000,8500,12000]){
  assert.equal(browserPreparationAt(c,run,'ssh',(min,max)=>{
   assert.deepEqual([min,max],[5000,12001]);return lead;
  }),target-lead);
 }
 for(let i=0;i<100;i++){
  const at=browserPreparationAt(c,run,'ssh');
  assert.ok(Number.isInteger(at)&&at>=target-12000&&at<=target-5000);
 }
 assert.equal(browserPreparationAt(c,run,'local',()=>assert.fail('no random for local')),scheduled-120000);
 assert.equal(browserPreparationAt(c,{...run,replay:true},'ssh',()=>assert.fail('no random for replay')),null);
});
test('merge by post ID and prefer latest visible data',()=>{
 assert.deepEqual(mergeSearchRows([{id:'1',displayName:'old'},{id:'2'}],[{id:'1',displayName:'new'},{id:'3'}]),[
  {id:'1',displayName:'new',earlyOnly:false},{id:'2',earlyOnly:true},{id:'3',earlyOnly:false}]);
});
test('early-only winner is quoted after successful final search',async()=>{
 const report={day:'2026-12-07',mode:'live',runId:'run',paginationExhausted:true,ranking:[{rank:1,id:'1',userId:'2',earlyOnly:true}]};
 const quotes=[];
 const ok=await publishWinners({publish:true,timezone:'Asia/Tokyo',winnerText:'Winner'},report,{quote:async(text,id)=>{quotes.push(id);return '3';}},{today:report.day,save:async()=>{},claimFn:async()=>true});
 assert.equal(ok,true);assert.deepEqual(quotes,['1']);assert.equal(report.publication.winner.state,'posted');
});

test('recovery preserves existing profile fields for the same post and user',()=>{
 const previous={id:'1',userId:'2',username:'known',displayName:'Known',avatar:'https://pbs.twimg.com/profile_images/123/photo.png'};
 const official={id:'1',userId:'2',username:null,displayName:null,avatar:null,source:'official'};
 assert.deepEqual(mergeSearchRows([previous],[official]),[{...official,username:previous.username,displayName:previous.displayName,avatar:previous.avatar,earlyOnly:false}]);
});
