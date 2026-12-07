import {spawn} from 'node:child_process';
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
export async function searchX(query,c,{onPage,env=process.env,spawnProcess=spawn}={}){
 const session=resolve(env.X_SEARCH_SESSION_PATH||'x_session.json');
 const retryMax=c.retryMaxDelayMs/1000;
 const retryBase=Math.min(retryMax,Math.max(0.001,c.retryBaseMs/1000));
 const args=['-m','scripts.collect','--ranker','--headless','--query',query,'--session',session,'--max-scroll',String(c.maxScroll),'--scroll-wait',String(c.scrollWaitMs),'--timeout',String(c.timeoutMs),'--response-timeout',String(c.timeoutMs),'--max-retries',String(c.readAttempts-1),'--retry-base',String(retryBase),'--retry-max',String(retryMax)];
 const child=spawnProcess(env.X_SEARCH_PYTHON||'python3',args,{cwd:fileURLToPath(new URL('../x_search/',import.meta.url)),stdio:['ignore','pipe','pipe'],env});
 // Collector stderr is not copied into public logs; it may contain browser details.
 child.stderr.resume();
 const done=new Promise(resolve=>{
  child.once('error',()=>resolve({error:true}));
  child.once('close',(code,signal)=>resolve({code,signal}));
 });
 let last={rows:[],pages:0,exhausted:false,reason:'search-not-finished'},final=null;
 try{
  for await(const line of createInterface({input:child.stdout,crlfDelay:Infinity})){
   if(!line.trim())continue;
   if(final)throw Error('Unexpected event after final x-search result');
   const event=JSON.parse(line),result=decodeSearchEvent(event);
   if(event.type==='final')final=result;
   else {last=result;if(onPage)await onPage(result);}
  }
 }catch(e){
  child.kill();
  await done;
  throw Error('Invalid or interrupted x-search output',{cause:e});
 }
 const status=await done;
 if(status.error||status.code!==0||!final){
  return {...last,exhausted:false,reason:'x-search-failed',diagnostic:{kind:status.error?'spawn-failed':status.signal?'interrupted':!final&&status.code===0?'missing-final':'collector-exit',exitCode:status.code??null}};
 }
 return final;
}
