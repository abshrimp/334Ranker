import {spawn} from 'node:child_process';
import {searchBackend,sshCollector} from './x-search-ssh.mjs';
import {createInterface} from 'node:readline';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

export function toRankingRows(tweets){
 if(!Array.isArray(tweets))throw Error('Invalid x-search tweets');
 return tweets.map(t=>{
  if(!t||typeof t!=='object'||typeof t.retweeted!=='boolean')throw Error('Invalid x-search tweet');
  return {id:t.id_str,userId:t.user_id_str,username:t.user?.screen_name??null,text:t.full_text,retweet:t.retweeted,displayName:t.user?.name??null,avatar:t.user?.avatar_image_url??null};
 });
}
export function decodeSearchEvent(event){
 if(!event||!['progress','final'].includes(event.type)||!Number.isSafeInteger(event.pages)||event.pages<0||typeof event.exhausted!=='boolean')throw Error('Invalid x-search event');
 const exhausted=event.type==='final'&&event.exhausted&&event.pages>0;
 return {rows:toRankingRows(event.tweets),pages:event.pages,exhausted,reason:exhausted?null:event.type==='final'?'scroll-cap-or-unconfirmed-end':'in-progress'};
}
export function searchStatus(event){
 const number=(n)=>Number.isSafeInteger(n)&&n>=0;
 const labels={'session-validated':'Session validated','browser-start':'Launching Chromium','early-page-open':'Opening early X Latest search','early-skipped':'Early snapshot skipped','early-partial':'Partial early snapshot retained','startup-error':'Chrome startup failed','profile-busy-error':'Chrome profile is in use','clock-verified':'VM clock verified','clock-corrected':'VM clock corrected','clock-error':'VM clock synchronization check failed','session-recheck':'Session indicator missing; rechecking for up to 5 s','session-recovered':'Session indicator recovered','login-check':'Checking signed-in X home page','browser-ready':'Browser ready; signed-in page confirmed','screenshot-saved':'Diagnostic screenshot saved','screenshot-skipped':'Diagnostic screenshot skipped or unavailable','waiting-for-start':'Waiting for scheduled search','page-open':'Opening X Latest search','session-error':'Session invalid or login required','access-error':'Access denied or rate limited; no retry','challenge-error':'Cloudflare security challenge; collection stopped without retry','challenge-observing':'Observing challenge page for 15 seconds (diagnostics only)','transient-error':'Temporary failure; retry limit reached','response-error':'Unexpected search response','incomplete-search-error':'Search stopped without confirmed completion','collection-error':'Browser or collection failure','output-error':'Output failure','unexpected-error':'Unexpected collector failure'};
 const code=event.code;
 if(['clock-verified','clock-corrected'].includes(code)&&event.nowMs!==undefined){
  if(!number(event.nowMs)||event.nowMs>8640000000000000||!['ntp','system'].includes(event.clockSource)||!Number.isFinite(event.offsetMs)||(event.clockSource==='system'?event.uncertaintyMs!==null:!Number.isFinite(event.uncertaintyMs)||event.uncertaintyMs<0)||typeof event.ntpSynchronized!=='boolean')throw Error('Invalid clock status');
  return {message:labels[code]+' | '+event.clockSource+' | correction '+event.offsetMs+' ms | uncertainty '+(event.uncertaintyMs===null?'unmeasured':event.uncertaintyMs+' ms'),code,nowMs:event.nowMs,clockSource:event.clockSource,offsetMs:event.offsetMs,uncertaintyMs:event.uncertaintyMs,ntpSynchronized:event.ntpSynchronized};
 }
 if(code==='early-network-diagnostic'){
  const counts=['requests','responses','finished','failed','otherGraphql','loaderMismatch','elapsedMs'];
  const times=['firstRequestMs','firstResponseMs'];
  const failures=['none','blocked','other','net::ERR_TIMED_OUT','net::ERR_CONNECTION_RESET','net::ERR_CONNECTION_CLOSED','net::ERR_CONNECTION_TIMED_OUT','net::ERR_INTERNET_DISCONNECTED','net::ERR_NETWORK_CHANGED','net::ERR_ABORTED','net::ERR_NAME_NOT_RESOLVED','net::ERR_BLOCKED_BY_CLIENT'];
  if(!counts.every(k=>number(event[k]))||!times.every(k=>event[k]===null||number(event[k]))||!failures.includes(event.failure))throw Error('Invalid early network diagnostic');
  const elapsed=k=>event[k]===null?'none':event[k]+' ms';
  return {message:'Early network | requests: '+event.requests+' | responses: '+event.responses+' | finished: '+event.finished+' | failed: '+event.failed+' | other GraphQL: '+event.otherGraphql+' | loader mismatch: '+event.loaderMismatch+' | failure: '+event.failure+' | first request: '+elapsed('firstRequestMs')+' | first response: '+elapsed('firstResponseMs')+' | elapsed: '+event.elapsedMs+' ms',code};
 }
 if(code==='http-response'){
  if(!['navigation','search-timeline'].includes(event.source)||!number(event.httpStatus)||event.httpStatus<100||event.httpStatus>599)throw Error('Invalid HTTP response status');
  return {message:(event.source==='navigation'?'Page navigation':'SearchTimeline')+' HTTP '+event.httpStatus,code};
 }
 if(code==='attempt'||code==='scroll'){
  if(!number(event.current)||!number(event.total)||event.current>event.total||(code==='scroll'&&!number(event.count)))throw Error('Invalid search status');
  return {message:(code==='attempt'?'Attempt ':'Scroll ')+event.current+'/'+event.total+(code==='scroll'?' | Collected: '+event.count:''),code};
 }
 if(code==='retry'){
  if(typeof event.seconds!=='number'||!Number.isFinite(event.seconds)||event.seconds<0)throw Error('Invalid retry status');
  const detail=['startup-timeout','chrome-exited','cdp-connect'].includes(event.detail)?event.detail:null;
  return {message:'Temporary failure'+(detail?' ('+detail+')':'')+'; retrying in '+event.seconds+' s',code};
 }
 if(typeof code!=='string'||!Object.hasOwn(labels,code))throw Error('Invalid search status code');
 const httpStatus=number(event.httpStatus)&&event.httpStatus>=400&&event.httpStatus<=599?event.httpStatus:null;
 const detail=['startup-timeout','chrome-exited','cdp-connect','profile-in-use','late-start','unsupported-backend','no-response','temporary-failure','missing-display','missing-binary','stale-profile','search-time-limit','no-new-posts','scroll-cap-or-unconfirmed-end','browser-login-required','browser-session-unconfirmed','browser-profile-missing','account-verification'].includes(event.detail)?event.detail:null;
 return {message:labels[code]+(httpStatus?' (HTTP '+httpStatus+')':'')+(detail?' ('+detail+')':''),code,...(detail?{detail}:{}),...(httpStatus?{httpStatus}:{}),...(['page-open','early-page-open'].includes(code)&&number(event.startedAtMs)&&event.startedAtMs<=8640000000000000?{startedAtMs:event.startedAtMs}:{})};
}
export async function searchX(query,c,{onPage,onEarly,onStatus=message=>console.log('[search] '+message),startAtMs=null,earlyAtMs=null,clockOffsetMs=null,headless=true,screenshotDir=null,env=process.env,spawnProcess=spawn}={}){
 const backend=searchBackend(env);
 const session=resolve(env.X_SEARCH_SESSION_PATH||'x_session.json');
 const retryMax=c.retryMaxDelayMs/1000;
 const retryBase=Math.min(retryMax,Math.max(0.001,c.retryBaseMs/1000));
 const shared=['--query',query,'--max-scroll',String(c.maxScroll),'--scroll-wait',String(c.scrollWaitMs),'--timeout',String(c.timeoutMs),'--response-timeout',String(c.timeoutMs),'--max-retries',String(c.readAttempts-1),'--retry-base',String(retryBase),'--retry-max',String(retryMax)];
 // Send explicit zero too: collector defaults are now nonzero.
 shared.push('--initial-wait-jitter',String(c.initialWaitJitterMs??2000),'--scroll-wait-jitter',String(c.scrollWaitJitterMs??1000),'--scroll-px-jitter',String(c.scrollPxJitter??150));
 if(c.firstScrollJitterMs)shared.push('--first-scroll-jitter',String(c.firstScrollJitterMs));
 if(c.scrollBatchPauseMs)shared.push('--scroll-batch-size',String(c.scrollBatchSize??10),'--scroll-batch-pause',String(c.scrollBatchPauseMs));
 if(startAtMs!==null){if(!Number.isSafeInteger(startAtMs)||startAtMs<0)throw Error('Invalid search start time');shared.push('--start-at-ms',String(startAtMs));}
 if(earlyAtMs!==null){if(!Number.isSafeInteger(earlyAtMs)||earlyAtMs<0||startAtMs===null||earlyAtMs>=startAtMs)throw Error('Invalid early search start time');shared.push('--early-at-ms',String(earlyAtMs));}
 if(backend==='ssh'&&startAtMs!==null)shared.push('--clock-max-error-ms',String(c.clockMaxErrorMs??500));
 const args=['-m','scripts.collect','--ranker','--session',session,...shared];
 if(headless)args.push('--headless');
 if(backend==='local'){
  const profile=(c.mode??env.RUN_MODE)==='test'?c.testProfileDir:c.profileDir;
  if(profile)args.push('--profile-dir',resolve(profile),'--profile-lock-timeout',String(c.profileLockTimeoutSec??30));
  if(c.forceStorageState)args.push('--force-storage-state');
  if(c.verifyHomeBeforeSearch)args.push('--verify-home-before-search');
 }
 if(screenshotDir)args.push('--screenshot-dir',resolve(screenshotDir));
 // Remote session, browser mode and diagnostic paths are controlled by the VM.
 const launch=backend==='ssh'?sshCollector(shared,env):{command:env.X_SEARCH_PYTHON||'python3',args};
 const child=spawnProcess(launch.command,launch.args,{cwd:fileURLToPath(new URL('../x_search/',import.meta.url)),stdio:['ignore','pipe','pipe'],env:backend==='local'&&Number.isFinite(clockOffsetMs)?{...env,RANKER_CLOCK_OFFSET_MS:String(Math.round(clockOffsetMs))}:env});
 // Collector stderr is not copied into public logs; it may contain browser details.
 child.stderr.resume();
 const done=new Promise(resolve=>{
  child.once('error',()=>resolve({error:true}));
  child.once('close',(code,signal)=>resolve({code,signal}));
 });
 let last={rows:[],pages:0,exhausted:false,reason:'search-not-finished'},final=null,failure=null,earlySeen=false,finalStarted=false;
 try{
  for await(const line of createInterface({input:child.stdout,crlfDelay:Infinity})){
   if(!line.trim())continue;
   if(final)throw Error('Unexpected event after final x-search result');
   const event=JSON.parse(line);
   if(event?.type==='status'){
    const status=searchStatus(event);
    await onStatus(status.message,status);
    if(status.code==='page-open')finalStarted=true;
    if(status.code.endsWith('-error'))failure={kind:status.code,...(status.httpStatus?{httpStatus:status.httpStatus}:{}),...(status.detail?{detail:status.detail}:{})};
    continue;
   }
   if(event?.type==='early'){
    if(earlyAtMs===null||earlySeen||finalStarted||!Number.isSafeInteger(event.pages)||event.pages<1)throw Error('Invalid early snapshot event');
    earlySeen=true;
    if(onEarly)await onEarly({rows:toRankingRows(event.tweets),pages:event.pages});
    continue;
   }
   const result=decodeSearchEvent(event);
   if(event.type==='final')final=result;
   else {last=result;if(onPage)await onPage(result);}
  }
 }catch(e){
  child.kill();
  await done;
  throw Error('Invalid or interrupted x-search output'+(failure?' ('+failure.kind+(failure.detail?': '+failure.detail:'')+')':''),{cause:e});
 }
 const status=await done;
 if(status.error||status.code!==0||!final||failure){
  return {...last,exhausted:false,reason:failure?.kind==='incomplete-search-error'?(failure.detail??'scroll-cap-or-unconfirmed-end'):'x-search-failed',diagnostic:{kind:status.error?'spawn-failed':status.signal?'interrupted':backend==='ssh'&&status.code===255?'ssh-failed':!final&&status.code===0?'missing-final':'collector-exit',...failure,exitCode:status.code??null}};
 }
 return final;
}
