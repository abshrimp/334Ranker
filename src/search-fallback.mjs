import {mergeSearchRows} from './early-search.mjs';
import {AndroidSearchClient,androidCredentials} from './android-search.mjs';

const empty=()=>({rows:[],pages:0,exhausted:false,reason:'search-not-finished'});
const blocked=d=>[401,403,429].includes(d?.httpStatus)||['access-error','challenge-error','clock-error'].includes(d?.kind??d?.code)||((d?.kind??d?.code)==='session-error'&&!['browser-login-required','browser-session-unconfirmed','browser-profile-missing'].includes(d?.detail));
export async function androidFallback(day,query,c,{onPage,env=process.env}={}){
 const client=new AndroidSearchClient(androidCredentials(env));
 return client.search(day,30,{query,count:30,timeoutMs:c.timeoutMs,readAttempts:c.readAttempts,retryBaseMs:c.retryBaseMs,retryMaxDelayMs:c.retryMaxDelayMs,keepPartial:true,onPage});
}
// A complete browser result (even zero posts) never triggers a second search.
// Keep prior rows for ranking, but require a complete final search before publication.
export async function searchWithFallback({browser,android,onPage=async()=>{},onFallback=async()=>{},env=process.env}){
 let last=empty(),browserResult,terminalStatus;
 try{
  browserResult=await browser({onPage:async p=>{last=p;await onPage(p);},onStatus:s=>{if(blocked(s))terminalStatus={kind:s.kind??s.code,...(s.httpStatus?{httpStatus:s.httpStatus}:{}),...(s.detail?{detail:s.detail}:{})};}});
 }catch{
  browserResult={...last,exhausted:false,reason:'x-search-failed',diagnostic:terminalStatus??{kind:'browser-exception'}};
 }
 if(browserResult.exhausted)return browserResult;
 if(blocked(browserResult.diagnostic)||terminalStatus){
  await onFallback({state:'skipped',reason:'access-or-clock-restriction',browser:browserResult});
  return browserResult;
 }
 if(String(env.X_SEARCH_ANDROID_FALLBACK??'true').trim().toLowerCase()==='false'){
  await onFallback({state:'skipped',reason:'android-disabled',browser:browserResult});
  return browserResult;
 }
 await onFallback({state:'started',browser:browserResult});
 let partial=empty(),fallback;
 const combine=p=>({...p,rows:mergeSearchRows(browserResult.rows,p.rows)});
 try{
  fallback=await android({onPage:async p=>{partial=p;await onPage(combine(p));}});
 }catch{
  fallback={...partial,exhausted:false,reason:'android-fallback-failed',diagnostic:{kind:'android-unavailable-or-failed'}};
 }
 await onFallback({state:fallback.exhausted?'completed':'failed',browser:browserResult,fallback});
 return combine(fallback);
}
