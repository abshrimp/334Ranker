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
function mockProcess(events,code,headless=true){
 return (command,args,opts)=>{
  assert.equal(command,'python3');assert.ok(args.includes('--ranker'));assert.equal(args.includes('--headless'),headless);assert.ok(args.includes('query'));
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

test('scheduled search forwards start time and safely exposes navigation timestamp',async()=>{
 const start=1796582101000;
 const seen=[];
 const mock=mockProcess([{type:'status',code:'browser-ready'},{type:'status',code:'waiting-for-start'},{type:'status',code:'page-open',startedAtMs:start},{type:'final',tweets:[],pages:1,exhausted:true}],0);
 const result=await searchX('query',settings({}),{env:{},startAtMs:start,spawnProcess:(cmd,args,opts)=>{
  assert.equal(args[args.indexOf('--start-at-ms')+1],String(start));return mock(cmd,args,opts);
 },onStatus:(message,status)=>seen.push(status)});
 assert.equal(seen[2].startedAtMs,start);
 assert.equal(result.exhausted,true);
 assert.equal(settings({}).prepareBeforeSeconds,120);
 assert.equal(settings({X_SEARCH_PREPARE_BEFORE_SECONDS:'0'}).prepareBeforeSeconds,0);
});

test('headed diagnostic run omits headless and forwards screenshot folder',async()=>{
 const mock=mockProcess([{type:'status',code:'http-response',source:'navigation',httpStatus:403},{type:'status',code:'screenshot-saved'},{type:'status',code:'access-error',httpStatus:403}],1,false);
 const seen=[];
 const result=await searchX('query',settings({}),{headless:false,screenshotDir:'/tmp/diagnostics',env:{},onStatus:m=>seen.push(m),spawnProcess:(cmd,args,opts)=>{
  assert.equal(args[args.indexOf('--screenshot-dir')+1],'/tmp/diagnostics');
  return mock(cmd,args,opts);
 }});
 assert.equal(result.exhausted,false);
 assert.equal(result.diagnostic.httpStatus,403);
 assert.ok(seen.includes('Page navigation HTTP 403'));
 assert.ok(seen.includes('Diagnostic screenshot saved'));
});

test('SSH streams the same progress and final result without sending VM session or diagnostic paths',async()=>{
 const env={X_SEARCH_BACKEND:'ssh',X_SEARCH_SSH_HOST:'vm.example.com',X_SEARCH_SSH_USER:'ranker',X_SEARCH_SSH_KEY_PATH:'/tmp/id',X_SEARCH_SSH_KNOWN_HOSTS_PATH:'/tmp/hosts',X_SEARCH_SESSION_PATH:'/private/session'};
 const query="334 ' test ; $(echo nope)";
 const progress={type:'progress',tweets:[tweet],pages:1,exhausted:false};
 const final={...progress,type:'final',exhausted:true};
 const seen=[];
 const result=await searchX(query,settings({}),{env,startAtMs:1796582101000,screenshotDir:'/private/screens',onPage:p=>seen.push(p),spawnProcess:(cmd,args)=>{
  assert.equal(cmd,'ssh');assert.ok(args.includes('StrictHostKeyChecking=yes'));assert.ok(args.includes('BatchMode=yes'));
  assert.ok(args.includes('UserKnownHostsFile=/tmp/hosts'));
  assert.ok(args.at(-1).includes("'collect-v1'"));assert.ok(args.at(-1).includes("'1796582101000'"));
  assert.ok(!args.at(-1).includes('/private/'));assert.ok(args.at(-1).includes("'\\''"));
  return mockProcess([progress,final],0)('python3',['--ranker','--headless','query']);
 }});
 assert.equal(seen.length,1);assert.equal(result.exhausted,true);
 const failure=await searchX(query,settings({}),{env,spawnProcess:()=>mockProcess([progress,final],255)('python3',['--ranker','--headless','query'])});
 assert.equal(failure.exhausted,false);assert.equal(failure.diagnostic.kind,'ssh-failed');
 await assert.rejects(searchX('query',settings({}),{env:{...env,X_SEARCH_SSH_HOST:'-oProxyCommand=bad'}}),/SSH search configuration/);
 await assert.rejects(searchX('query',settings({}),{env:{X_SEARCH_BACKEND:'other'}}),/Invalid X_SEARCH_BACKEND/);
});

test('one collector invocation streams early snapshot independently from final completion',async()=>{
 const early={type:'early',tweets:[tweet],pages:3};
 const final={type:'final',tweets:[],pages:1,exhausted:true};
 const snapshots=[];
 let calls=0;
 const result=await searchX('query',settings({}),{env:{},earlyAtMs:1000,startAtMs:2000,onEarly:p=>snapshots.push(p),spawnProcess:(cmd,args,opts)=>{
  calls++;assert.equal(args[args.indexOf('--early-at-ms')+1],'1000');
  return mockProcess([early,{type:'status',code:'page-open',startedAtMs:2000},final],0)(cmd,args,opts);
 }});
 assert.equal(calls,1);assert.equal(snapshots[0].pages,3);assert.equal(snapshots[0].rows.length,1);assert.equal(result.rows.length,0);assert.equal(result.exhausted,true);
});

test('incomplete collection preserves partial rows and stop reason',async()=>{
 const events=[{type:'progress',tweets:[tweet],pages:1,exhausted:false},{type:'status',code:'incomplete-search-error',detail:'no-new-posts'}];
 const result=await searchX('query',settings({}),{env:{},spawnProcess:mockProcess(events,1),onStatus:()=>{}});
 assert.equal(result.rows.length,1);assert.equal(result.exhausted,false);
 assert.equal(result.reason,'no-new-posts');assert.equal(result.diagnostic.kind,'incomplete-search-error');
});

test('default scroll cap is 400 and explicit cap is preserved',()=>{
 assert.equal(settings({}).maxScroll,400);
 assert.equal(settings({}).scrollWaitMs,4000);
 assert.throws(()=>settings({X_SEARCH_MAX_SCROLL:'401'}),/X_SEARCH_MAX_SCROLL/);
 assert.equal(settings({X_SEARCH_MAX_SCROLL:'30'}).maxScroll,30);
});

test('jitter settings default to nonzero and validate bounds',()=>{
 const defaults=settings({});
 assert.equal(defaults.initialWaitJitterMs,2000);assert.equal(defaults.scrollWaitJitterMs,1000);assert.equal(defaults.scrollPxJitter,150);
 for(const [key,max] of [['X_SEARCH_INITIAL_WAIT_JITTER_MS',60000],['X_SEARCH_SCROLL_WAIT_JITTER_MS',60000],['X_SEARCH_SCROLL_PX_JITTER',1000]]){
  for(const value of ['-1',String(max+1),'0.5','NaN','Infinity'])assert.throws(()=>settings({[key]:value}),new RegExp(key));
 }
 const c=settings({X_SEARCH_INITIAL_WAIT_JITTER_MS:'60000',X_SEARCH_SCROLL_WAIT_JITTER_MS:'500',X_SEARCH_SCROLL_PX_JITTER:'1000'});
 assert.equal(c.initialWaitJitterMs,60000);assert.equal(c.scrollWaitJitterMs,500);assert.equal(c.scrollPxJitter,1000);
});

test('jitter defaults and explicit zero are forwarded to local and SSH',async()=>{
 const final={type:'final',tweets:[],pages:1,exhausted:true};
 const mock=mockProcess([final],0);
 const c=settings({X_SEARCH_INITIAL_WAIT_JITTER_MS:'600',X_SEARCH_SCROLL_WAIT_JITTER_MS:'200',X_SEARCH_SCROLL_PX_JITTER:'100'});
 const zero=settings({X_SEARCH_INITIAL_WAIT_JITTER_MS:'0',X_SEARCH_SCROLL_WAIT_JITTER_MS:'0',X_SEARCH_SCROLL_PX_JITTER:'0'});
 const sshEnv={X_SEARCH_BACKEND:'ssh',X_SEARCH_SSH_HOST:'vm.example.com',X_SEARCH_SSH_USER:'ranker',X_SEARCH_SSH_KEY_PATH:'/tmp/id',X_SEARCH_SSH_KNOWN_HOSTS_PATH:'/tmp/hosts'};
 for(const env of [{},sshEnv]){
  for(const config of [c,settings({}),zero]){
   const expected=[['--initial-wait-jitter',config.initialWaitJitterMs],['--scroll-wait-jitter',config.scrollWaitJitterMs],['--scroll-px-jitter',config.scrollPxJitter]];
   const result=await searchX('query',config,{env,spawnProcess:(cmd,args,opts)=>{
    if(env.X_SEARCH_BACKEND==='ssh'){
     for(const [flag,value] of expected)assert.ok(args.at(-1).includes("'"+flag+"' '"+value+"'"));
     return mock('python3',['--ranker','--headless','query']);
    }
    for(const [flag,value] of expected)assert.equal(args[args.indexOf(flag)+1],String(value));
    return mock(cmd,args,opts);
   }});
   assert.equal(result.exhausted,true);
  }
 }
});

test('optional request pacing settings and bounds',()=>{
 const c=settings({});
 assert.equal(c.firstScrollJitterMs,0);assert.equal(c.scrollBatchSize,10);assert.equal(c.scrollBatchPauseMs,0);assert.equal(c.verifyHomeBeforeSearch,false);
 for(const [key,value] of [['X_SEARCH_FIRST_SCROLL_JITTER_MS','-1'],['X_SEARCH_SCROLL_BATCH_SIZE','0'],['X_SEARCH_SCROLL_BATCH_SIZE','201'],['X_SEARCH_SCROLL_BATCH_PAUSE_MS','60001'],['X_SEARCH_VERIFY_HOME_BEFORE_SEARCH','yes']]){
  assert.throws(()=>settings({[key]:value}),new RegExp(key));
 }
});

test('optional request pacing reaches both backends; home verification is local only',async()=>{
 const c=settings({X_SEARCH_FIRST_SCROLL_JITTER_MS:'500',X_SEARCH_SCROLL_BATCH_SIZE:'10',X_SEARCH_SCROLL_BATCH_PAUSE_MS:'1000',X_SEARCH_VERIFY_HOME_BEFORE_SEARCH:'true'});
 const sshEnv={X_SEARCH_BACKEND:'ssh',X_SEARCH_SSH_HOST:'vm.example.com',X_SEARCH_SSH_USER:'ranker',X_SEARCH_SSH_KEY_PATH:'/tmp/id',X_SEARCH_SSH_KNOWN_HOSTS_PATH:'/tmp/hosts'};
 const mock=mockProcess([{type:'final',tweets:[],pages:1,exhausted:true}],0);
 for(const env of [{},sshEnv]){
  for(const config of [c,settings({})]){
   const enabled=config===c;
   await searchX('query',config,{env,spawnProcess:(cmd,args,opts)=>{
    const flags=[['--first-scroll-jitter','500'],['--scroll-batch-size','10'],['--scroll-batch-pause','1000']];
    if(env.X_SEARCH_BACKEND==='ssh'){
     for(const [flag,value] of flags)assert.equal(args.at(-1).includes("'"+flag+"' '"+value+"'"),enabled);
     assert.ok(!args.at(-1).includes('--verify-home-before-search'));
     return mock('python3',['--ranker','--headless','query']);
    }
    for(const [flag,value] of flags){
     assert.equal(args.includes(flag),enabled);
     if(enabled)assert.equal(args[args.indexOf(flag)+1],value);
    }
    assert.equal(args.includes('--verify-home-before-search'),enabled);
    return mock(cmd,args,opts);
   }});
  }
 }
});

test('early network diagnostic accepts only counters and allowlisted errors',()=>{
 const event={code:'early-network-diagnostic',requests:1,responses:0,finished:0,failed:1,otherGraphql:2,loaderMismatch:0,failure:'net::ERR_CONNECTION_RESET',elapsedMs:30000,firstRequestMs:12,firstResponseMs:null,url:'private'};
 const result=searchStatus(event);
 assert.match(result.message,/requests: 1 .*failed: 1 .*first response: none/);
 assert.ok(!result.message.includes('private'));
 assert.throws(()=>searchStatus({...event,failure:'secret'}),/Invalid early network diagnostic/);
 assert.throws(()=>searchStatus({...event,requests:-1}),/Invalid early network diagnostic/);
});
