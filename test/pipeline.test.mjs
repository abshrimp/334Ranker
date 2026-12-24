import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {settings} from '../src/settings.mjs';
import {finalize} from '../src/finalize.mjs';
import {canPublishTop,publishOnce,saveReport} from '../src/report.mjs';
const day='2026-12-07';
const sample=()=>({day,runId:'test',paginationExhausted:true,ranking:[{rank:1,id:'1',userId:'1',elapsedMs:0}],publication:{winner:{state:'posted',id:'2'},top:'disabled'}});
async function withDir(fn){const output=await fs.mkdtemp(path.join(os.tmpdir(),'334-test-'));try{await fn({...settings({}),output,publish:true,receiver:'https://example.test',token:'mock'});}finally{await fs.rm(output,{recursive:true,force:true});}}
test('split render stage posts after PNG, then delivers final report',()=>withDir(async c=>{const calls=[],report=sample();const res=await finalize(report,c,{today:day,renderFn:async()=>{calls.push('render');return {data:Buffer.from('sample'),png:'test'}},claimFn:async()=>{calls.push('claim');return true},publisher:{upload:async()=>{calls.push('upload');return '3'},post:async(text,id)=>{assert.equal(id,'3');assert.equal(text,"Today's top 30");calls.push('post');return '4'}},deliverFn:async(_,r,files)=>{assert.equal(r.publication.top.id,'4');assert.ok(files.png);calls.push('deliver')}});assert.equal(res.failed,false);assert.deepEqual(calls,['render','upload','claim','post','deliver']);assert.equal(JSON.parse(await fs.readFile(path.join(c.output,day+'.json'))).publication.top.id,'4');}));
test('partial results and failed rendering still get delivered without posting',()=>withDir(async c=>{c.renderAttempts=1;const report=sample();report.paginationExhausted=false;let sent=false;const res=await finalize(report,c,{today:day,renderFn:async()=>{throw Error('render failed')},makePublisher:async()=>assert.fail('unexpected publication'),deliverFn:async(_,r,files)=>{assert.equal(r.renderError,'render failed');assert.equal(files.png,undefined);sent=true}});assert.equal(res.failed,true);assert.equal(sent,true);}));
test('winner reservation does not prevent independent top publication',()=>withDir(async c=>{const report=sample();assert.equal(await publishOnce(c,report,'winner',async()=>assert.fail('duplicate post'),async()=>false),false);assert.equal(canPublishTop(c,report,day),true);assert.equal(canPublishTop(c,sample(),'2026-12-08'),false);}));
test('native model marks medal glyphs for Apple Color Emoji',async()=>{
 const {rankingModel}=await import('../src/render.mjs');
 const m=await rankingModel(sample(),settings({}),{avatars:false});
 assert.equal(m.rows[0].rank,'🏆');assert.equal(m.rows[0].medal,true);
});
test('winner failure still allows an independent image post',()=>withDir(async c=>{const report=sample();report.publication.winner={state:'review_required',reason:'response lost'};let posted=0;await finalize(report,c,{today:day,renderFn:async()=>({data:Buffer.from('sample'),png:'test'}),claimFn:async()=>true,publisher:{upload:async()=> '3',post:async()=>{posted++;return '4'}},deliverFn:async()=>{}});assert.equal(posted,1);assert.equal(report.publication.top.id,'4');}));
for(const status of [401,403,429])test(`winner ${status} stops further X writes, but renders and delivers`,()=>withDir(async c=>{const report=sample();report.publication.winner={state:'review_required',httpStatus:status};let delivered=false;await finalize(report,c,{today:day,renderFn:async()=>({data:Buffer.from('sample'),png:'test'}),makePublisher:async()=>assert.fail('must not publish'),deliverFn:async()=>{delivered=true}});assert.equal(report.publication.top.state,'skipped');assert.equal(delivered,true);}));
test('render retries and last attempt omits avatars',()=>withDir(async c=>{const report=sample();c.publish=false;const calls=[];await finalize(report,c,{today:day,wait:async()=>{},renderFn:async(_,__,opts)=>{calls.push(opts.avatars);if(calls.length<3)throw Error('transient renderer crash');return {data:Buffer.from('sample'),png:'test'}},deliverFn:async()=>{}});assert.deepEqual(calls,[true,true,false]);assert.equal(report.render.attempt,3);}));
test('media failure leaves no public post claim, still delivers',()=>withDir(async c=>{const report=sample();let sent=false;const res=await finalize(report,c,{today:day,renderFn:async()=>({data:Buffer.from('sample'),png:'test'}),claimFn:async()=>assert.fail('must not reserve before media upload'),publisher:{upload:async()=>{throw Error('media failed')},post:async()=>assert.fail('must not post')},deliverFn:async()=>{sent=true}});assert.equal(res.failed,true);assert.equal(sent,true);}));
test('delivery failure leaves local report and finalization marker',()=>withDir(async c=>{const report=sample();c.publish=false;const res=await finalize(report,c,{today:day,renderFn:async()=>({data:Buffer.from('sample'),png:'test'}),deliverFn:async()=>{throw Error('receiver unavailable')}});assert.equal(res.failed,true);const saved=JSON.parse(await fs.readFile(path.join(c.output,day+'.json')));assert.equal(saved.delivery.state,'failed');assert.ok(saved.finalizationFinishedAt);}));
test('existing top claim state prevents another mutation',()=>withDir(async c=>{for(const state of ['reserved','posted','review_required']){const report=sample();report.publication.top={state};assert.equal(canPublishTop(c,report,day),false);}}));
test('temporary media failure retries upload, never public post creation',()=>withDir(async c=>{const report=sample();let upload=0,post=0;const res=await finalize(report,c,{today:day,wait:async()=>{},renderFn:async()=>({data:Buffer.from('sample'),png:'test'}),claimFn:async()=>true,publisher:{upload:async()=>{if(++upload<3)throw Object.assign(Error('temporary'),{status:503});return '3'},post:async()=>{post++;throw Object.assign(Error('uncertain'),{status:503})}},deliverFn:async()=>{}});assert.equal(upload,3);assert.equal(post,1);assert.equal(res.failed,true);assert.equal(report.publication.top.state,'review_required');}));

test('native model has Name, ID and Result in order without Source',async()=>{
 const {rankingModel}=await import('../src/render.mjs');
 const report=sample();Object.assign(report.ranking[0],{displayName:'<sample>',username:'example_123',source:'Twitter for iPhone'});
 const m=await rankingModel(report,settings({}),{avatars:false});
 assert.deepEqual(m.headers,['Rank','','Name','ID','Result [sec]']);
 assert.equal(m.rows[0].name,'<sample>');assert.equal(m.rows[0].username,'@example_123');assert.equal(m.rows[0].result,'0.000');assert.ok(!('source' in m.rows[0]));
 report.ranking[0].username=null;
 assert.equal((await rankingModel(report,settings({}),{avatars:false})).rows[0].username,'—');
});


test('saved reports and CSV omit redundant timing fields without mutating ranking',()=>withDir(async c=>{
 const report=sample();Object.assign(report.ranking[0],{timeJst:'03:33:59.995',elapsedMs:-5,distanceMs:5});
 const csv=await saveReport(c,report),saved=JSON.parse(await fs.readFile(path.join(c.output,day+'.json'),'utf8'));
 assert.equal(csv.split('\n')[0],'rank,user_id,username,post_id,elapsed_ms');
 assert.equal(csv.split('\n')[1],'"1","1","","1","-5"');
 assert.equal(saved.ranking[0].elapsedMs,-5);assert.ok(!('distanceMs' in saved.ranking[0]));assert.ok(!('timeJst' in saved.ranking[0]));
 assert.equal(report.ranking[0].distanceMs,5);assert.equal(report.ranking[0].timeJst,'03:33:59.995');
}));

test('all tied winners are quoted while image rendering proceeds, then final snapshot includes every state',{timeout:5000},()=>withDir(async c=>{
 const report=sample();report.publication.winner='disabled';report.mode='live';
 report.ranking.push({rank:1,id:'2',userId:'2',elapsedMs:0},{rank:3,id:'3',userId:'3',elapsedMs:1});
 const claims=[],quotes=[];
 let releaseQuote,releaseRender;
 const rendered=new Promise(resolve=>{releaseQuote=resolve;});
 const quoted=new Promise(resolve=>{releaseRender=resolve;});
 const result=await finalize(report,c,{today:day,publishWinnerPosts:true,
  claimFn:async(_,d,k)=>{claims.push(k);return true;},
  publisher:{quote:async(text,id)=>{releaseRender();await rendered;quotes.push([text,id]);return '10'+id;},upload:async()=> 'media',post:async()=>{assert.equal(quotes.length,2);return '99';}},
  renderFn:async()=>{releaseQuote();await quoted;return {data:Buffer.from('sample'),png:'test'};},
  deliverFn:async(_,r)=>{assert.deepEqual(r.publication.winner.items.map(i=>i.id),['101','102']);assert.equal(r.publication.top.id,'99');}
 });
 assert.equal(result.failed,false);assert.deepEqual(claims,['winner-1','winner-2','top']);assert.deepEqual(quotes,[["Today's winner",'1'],["Today's winner",'2']]);
}));
test('duplicate individual winner is skipped; rate limit stops later quotes and image mutation',()=>withDir(async c=>{
 const report=sample();report.mode='live';report.publication.winner='disabled';
 report.ranking.push({rank:1,id:'2',userId:'2',elapsedMs:0},{rank:1,id:'3',userId:'3',elapsedMs:0});
 const calls=[];
 const result=await finalize(report,c,{today:day,publishWinnerPosts:true,claimFn:async(_,d,k)=>k!=='winner-1',
  publisher:{quote:async(text,id)=>{calls.push(id);throw Object.assign(Error('rate limit'),{status:429});},upload:async()=>assert.fail('must not upload')},
  renderFn:async()=>({data:Buffer.from('sample'),png:'test'}),deliverFn:async()=>{}});
 assert.equal(result.failed,true);assert.deepEqual(calls,['2']);assert.deepEqual(report.publication.winner.items.map(i=>i.state),['already-claimed','review_required','skipped']);assert.equal(report.publication.top.state,'skipped');
}));

test('winner failure records the stage and sanitized reason while image delivery succeeds',()=>withDir(async c=>{
 const report=sample();report.mode='live';report.publication.winner='disabled';c.bufferKey='secret-value';
 const res=await finalize(report,c,{today:day,publishWinnerPosts:true,claimFn:async()=>true,
  publisher:{quote:async()=>{throw Object.assign(Error('Quote rejected: secret-value'),{stage:'create-post'})},upload:async()=> 'asset',post:async()=> '99'},
  renderFn:async()=>({data:Buffer.from('sample'),png:'test'}),deliverFn:async()=>{}});
 const saved=JSON.parse(await fs.readFile(path.join(c.output,day+'.json'),'utf8'));
 assert.equal(res.failed,true);assert.equal(saved.publication.winner.items[0].stage,'create-post');assert.equal(saved.publication.winner.items[0].reason,'Quote rejected: [redacted]');assert.equal(saved.publication.top.id,'99');
}));

test('participant-limited recovery publishes winners and top without claiming full minute exhaustion',()=>withDir(async c=>{
 const report=sample();report.mode='live';report.paginationExhausted=false;report.rankingStatus='final';
 report.rankingCoverage='participant-limit';report.stopReason='participant-limit-reached';
 report.metadata={officialFallback:{state:'limited',limitReached:true,order:'oldest-first',completedSeconds:1,participants:30}};
 report.ranking=Array.from({length:30},(_,i)=>({rank:i+1,id:String(i+1),userId:String(i+1),elapsedMs:i}));
 report.publication.winner='disabled';
 const calls=[];
 assert.equal(canPublishTop(c,report,day),true);
 const res=await finalize(report,c,{today:day,publishWinnerPosts:true,claimFn:async()=>true,
  publisher:{quote:async()=>{calls.push('winner');return '100'},upload:async()=> 'media',post:async()=>{calls.push('top');return '101'}},
  renderFn:async()=>({data:Buffer.from('sample'),png:'test'}),deliverFn:async(_,r)=>{assert.equal(r.paginationExhausted,false);assert.equal(r.rankingStatus,'final');assert.equal(r.publication.top.id,'101');}
 });
 assert.equal(res.failed,false);assert.deepEqual(calls,['winner','top']);
 const {rankingModel}=await import('../src/render.mjs');
 assert.ok(!(await rankingModel(report,c,{avatars:false})).title.startsWith('Provisional'));
}));

test('a failed or unverified recovery never receives the participant-limit publication exception',()=>withDir(async c=>{
 const report=sample();report.paginationExhausted=false;report.rankingStatus='final';report.rankingCoverage='participant-limit';report.stopReason='participant-limit-reached';
 report.ranking=Array.from({length:30},(_,i)=>({rank:i+1,id:String(i+1),userId:String(i+1),elapsedMs:i}));
 const good={state:'limited',limitReached:true,order:'oldest-first',completedSeconds:1,participants:30};
 for(const patch of [{state:'partial'},{limitReached:false},{order:'newest-first'},{completedSeconds:0},{participants:29}]){
  report.metadata={officialFallback:{...good,...patch}};
  assert.equal(canPublishTop(c,report,day),false);
 }
 report.metadata={officialFallback:good};report.stopReason='collection-failed';
 assert.equal(canPublishTop(c,report,day),false);
}));
