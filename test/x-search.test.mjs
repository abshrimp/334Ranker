import {test} from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import {settings} from '../src/settings.mjs';
import {toRankingRows,decodeSearchEvent,searchStatus,searchX} from '../src/x-search.mjs';
const tweet={id_str:'123',user_id_str:'456',full_text:'334',retweeted:false,user:{screen_name:'example',name:'Example',avatar_image_url:'https://example.test/avatar.jpg'}};
test('x-search mapping preserves IDs, user details and repost exclusion',()=>{
 assert.deepEqual(toRankingRows([tweet]),[{id:'123',userId:'456',text:'334',retweet:false,username:'example',displayName:'Example',avatar:'https://example.test/avatar.jpg'}]);
 assert.equal(toRankingRows([{...tweet,retweeted:true}])[0].retweet,true);
 assert.throws(()=>toRankingRows([{...tweet,retweeted:undefined}]));
});
test('only confirmed final results permit publication',()=>{
 const event={tweets:[tweet],pages:1,exhausted:true};
 assert.equal(decodeSearchEvent({...event,type:'progress'}).exhausted,false);
 assert.equal(decodeSearchEvent({...event,type:'final'}).exhausted,true);
 assert.equal(decodeSearchEvent({...event,type:'final',exhausted:false}).exhausted,false);
 assert.equal(decodeSearchEvent({...event,type:'final',pages:0}).exhausted,false);
});
function mockProcess(events,code){
 return (command,args,opts)=>{
  assert.equal(command,'python3');assert.ok(args.includes('--ranker'));assert.ok(args.includes('--headless'));assert.ok(args.includes('query'));
  const child=new EventEmitter();child.stdout=new PassThrough();child.stderr=new PassThrough();child.kill=()=>{};
  queueMicrotask(()=>{child.stdout.end(events.map(e=>JSON.stringify(e)).join('\n')+'\n');child.stderr.end();child.emit('close',code,null);});
  return child;
 };
}
test('progress is saved and nonzero exit never marks partial rows complete',async()=>{
 const progress={type:'progress',tweets:[tweet],pages:1,exhausted:false};
 const seen=[];
 const result=await searchX('query',settings({}),{env:{},spawnProcess:mockProcess([progress],1),onPage:p=>seen.push(p)});
 assert.equal(seen.length,1);assert.equal(result.rows.length,1);assert.equal(result.exhausted,false);assert.equal(result.reason,'x-search-failed');
});
test('successful collector final result retains existing contract',async()=>{
 const result=await searchX('query',settings({}),{env:{},spawnProcess:mockProcess([{type:'final',tweets:[tweet],pages:2,exhausted:true}],0)});
 assert.equal(result.exhausted,true);assert.equal(result.pages,2);
});

test('safe status events identify access failures without logging raw data',async()=>{
 const seen=[];
 const result=await searchX('query',settings({}),{env:{},spawnProcess:mockProcess([{type:'status',code:'attempt',current:1,total:3},{type:'status',code:'access-error',httpStatus:429,message:'private'}],1),onStatus:m=>seen.push(m)});
 assert.deepEqual(seen,['Attempt 1/3','Access denied or rate limited; no retry (HTTP 429)']);
 assert.equal(result.exhausted,false);
 assert.equal(result.diagnostic.httpStatus,429);
 assert.throws(()=>searchStatus({code:'arbitrary text'}));
});
