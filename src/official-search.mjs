import {snowflake} from './collector.mjs';
import {mergeSearchRows} from './early-search.mjs';
import {retry,retryAfterMs} from './retry.mjs';

const idValid=x=>typeof x==='string'&&/^[1-9][0-9]{0,19}$/.test(x);
const nameValid=x=>typeof x==='string'&&/^[A-Za-z0-9_]{1,15}$/.test(x)&&!/^[0-9]+$/.test(x);
const size=s=>[...s].length;
export const QUERY_LIMIT=512;
export const PAGE_SIZE=30;
export const PAGE_LIMIT=3;
export const INDEX_DELAY_MS=10000;
export const RECOVERY_USER_LIMIT=30;

// Prefer the stable user ID on ties; all-digit handles are ambiguous.
export function exclusionIdentifier(row){
 const id=idValid(row.userId)?row.userId:null;
 const name=nameValid(row.username)?row.username:null;
 return id&&name?(name.length<id.length?name:id):id??name;
}

export function buildExclusionQuery(keyword,ranking){
 const base=JSON.stringify(keyword)+' -is:retweet';
 if(size(base)>QUERY_LIMIT)throw Error('Official search keyword exceeds query limit');
 const unique=new Map();
 for(const row of ranking){
  if(!idValid(row.userId)||unique.has(row.userId))continue;
  unique.set(row.userId,row);
 }
 // A handle observed on multiple IDs is unsafe; use stable IDs instead.
 const owners=new Map();
 for(const row of unique.values()){
  if(nameValid(row.username)){
   const name=row.username.toLowerCase();
   owners.set(name,(owners.get(name)??0)+1);
  }
 }
 const candidates=[...unique.values()].map(row=>{
  const identifier=exclusionIdentifier(owners.get(row.username?.toLowerCase())>1?{...row,username:null}:row);
  return {id:row.userId,identifier};
 }).sort((a,b)=>a.identifier.length-b.identifier.length||a.id.localeCompare(b.id));
 let query=base;
 const excluded=[];
 for(const row of candidates){
  const clause=' -from:'+row.identifier;
  if(size(query+clause)>QUERY_LIMIT)continue;
  query+=clause;
  excluded.push(row.id);
 }
 return {query,excluded,knownIds:new Set(unique.keys()),omitted:unique.size-excluded.length};
}

export function officialPlan(report,target,cutoff,c,{fullWindow=false,windowStart=null}={}){
 const start=windowStart??Math.floor(target/1000)*1000;
 const end=fullWindow?Math.floor(cutoff/1000)*1000+1000:start+1000;
 const boundary=Math.min(cutoff,end-1)-target;
 return {...buildExclusionQuery(c.keyword,report.ranking),
  startTime:new Date(start).toISOString().replace('.000Z','Z'),
  endTime:new Date(end).toISOString().replace('.000Z','Z'),boundary,lowerBoundary:Math.max(0,start-target)};
}

// Public posts only. Retry transient read failures, never access restrictions.
export async function supplementOfficial(report,target,cutoff,c,{token=process.env.X_BEARER_TOKEN,fetcher=fetch,wait,log=()=>{},fullWindow=false,windowStart=null,pageLimit=null}={}){
 if(fullWindow)return searchRecoveryWindows(target,cutoff,c,{token,fetcher,wait,log});
 if(!token)throw Error('Missing X_BEARER_TOKEN for official supplement');
 const plan=officialPlan(report,target,cutoff,c,{windowStart});
 const rows=new Map(),tokens=new Set();
 let next=null,pages=0,received=0,requests=0;
 const attempts=c.readAttempts??3,limit=pageLimit??(c.officialMaxPages??PAGE_LIMIT);
 log(`Plan: ${plan.startTime} – ${plan.endTime} | known users: ${plan.knownIds.size} | excluded: ${plan.excluded.length} | unlisted: ${plan.omitted} | query length: ${size(plan.query)} | page cap: ${limit} | attempts/page: ${attempts}`);
 const summary=()=>({rows:[...rows.values()],pages,received,requests,excluded:plan.excluded.length,omitted:plan.omitted,queryLength:size(plan.query),boundary:plan.boundary});
 try{
 for(let i=0;i<limit;i++){
  const url=new URL('https://api.x.com/2/tweets/search/recent');
  const params={query:plan.query,start_time:plan.startTime,end_time:plan.endTime,
    'tweet.fields':'author_id,created_at,note_tweet',max_results:String(PAGE_SIZE),sort_order:'recency'};
  if(next)params.next_token=next;
  url.search=new URLSearchParams(params).toString();
  const body=await retry(async attempt=>{
   requests++;
   log(`Page ${i+1}/${limit} | attempt ${attempt}/${attempts}`);
   let response;
   try{
    response=await fetcher(url,{headers:{Authorization:'Bearer '+token},redirect:'error',signal:AbortSignal.timeout(c.timeoutMs??20000)});
   }catch(e){
    const transient=e instanceof TypeError||['AbortError','TimeoutError'].includes(e?.name);
    const failure=Error(e?.name==='TimeoutError'||e?.name==='AbortError'?'Official search timed out':'Official search request failed');
    failure.transient=transient;
    throw failure;
   }
   log(`Page ${i+1} | HTTP ${response.status??(response.ok?200:'unknown')}`);
   if(!response.ok){
    const error=Error('Official search HTTP '+response.status);
    error.status=response.status;
    error.retryAfter=retryAfterMs(response.headers?.get?.('retry-after'));
    throw error;
   }
   try{return await response.json();}catch(e){
    const error=Error('Official search response read failed');
    error.transient=e instanceof TypeError||['AbortError','TimeoutError'].includes(e?.name);
    throw error;
   }
  },{attempts,baseMs:c.retryBaseMs??1000,maxDelayMs:c.retryMaxDelayMs??10000,wait,
   shouldRetry:e=>e.transient===true||[500,502,503,504].includes(e.status),
   onRetry:(attempt,ms)=>log(`Page ${i+1} | retry ${attempt+1}/${attempts} in ${ms} ms`)});
  const data=body?.data??[];
  if(body?.errors?.length||!Array.isArray(data)||!Number.isSafeInteger(body?.meta?.result_count)||body.meta.result_count!==data.length||data.length>PAGE_SIZE)throw Error('Official search response incomplete');
  // Validate the entire page before retaining any rows from it.
  const pageRows=[];
  for(const post of data){
   if(!idValid(post?.id)||!idValid(post?.author_id)||typeof post.text!=='string')throw Error('Invalid official search post');
   if(plan.knownIds.has(post.author_id))continue;
   const elapsed=snowflake(post.id)-target;
   const text=post.note_tweet?.text??post.text;
   if(text!==c.keyword||elapsed<plan.lowerBoundary||elapsed>plan.boundary)continue;
   pageRows.push({id:post.id,userId:post.author_id,text,retweet:false,username:null,displayName:null,avatar:null,source:'official'});
  }
  for(const row of pageRows)rows.set(row.id,row);
  pages++;received+=data.length;
  const cursor=body.meta.next_token;
  log(`Page ${i+1} validated | received: ${data.length} | eligible: ${pageRows.length} | total unique: ${rows.size} | next page: ${cursor!=null?'yes':'no'}`);
  if(cursor===undefined||cursor===null){
   log(`Completed | pages: ${pages} | requests: ${requests} | retained: ${rows.size}`);
   return {...summary(),exhausted:true};
  }
  if(typeof cursor!=='string'||!cursor||tokens.has(cursor))throw Error('Invalid official search pagination');
  tokens.add(cursor);next=cursor;
 }
 throw Error('Official search page limit reached before completion');
 }catch(e){
  const reason=e instanceof Error?e.message:'Official search failed';
  log(`Stopped | ${reason} | validated pages: ${pages} | requests: ${requests} | retained: ${rows.size}`);
  return {...summary(),exhausted:false,reason};
 }
}



// Reverse the API's normal recency order: process the oldest second first.
// Complete each second (including all its pages) before checking the unique-user cap.
// A capped scan is NOT an exhausted one-minute search.
async function searchRecoveryWindows(target,cutoff,c,{token,fetcher,wait,log}){
 if(!token)throw Error('Missing X_BEARER_TOKEN for official recovery');
 const first=Math.floor(target/1000)*1000,last=Math.floor(cutoff/1000)*1000;
 const order=c.officialRecoveryOrder??'oldest-first';
 if(!['oldest-first','newest-first'].includes(order))throw Error('Invalid official recovery order');
 const step=order==='oldest-first'?1000:-1000;
 const start=step>0?first:last,finish=step>0?last:first;
 const rows=new Map(),users=new Set();
 const limit=c.officialFallbackMaxPages??100;
 let pages=0,received=0,requests=0,completedSeconds=0,lastWindow=null;
 const summary=()=>({rows:[...rows.values()],pages,received,requests,excluded:0,omitted:0,queryLength:size(buildExclusionQuery(c.keyword,[]).query),boundary:cutoff-target,order,completedSeconds,participants:users.size,lastWindow});
 for(let second=start;step>0?second<=finish:second>=finish;second+=step){
  if(pages>=limit)return {...summary(),exhausted:false,reason:'Official recovery page limit reached before completion'};
  const label=new Date(second).toISOString();
  log('Window '+label+' | participants so far: '+users.size+'/'+RECOVERY_USER_LIMIT);
  const result=await supplementOfficial({ranking:[]},target,cutoff,c,{token,fetcher,wait,log,windowStart:second,pageLimit:limit-pages});
  pages+=result.pages;received+=result.received;requests+=result.requests;
  for(const row of result.rows){rows.set(row.id,row);users.add(row.userId);}
  if(!result.exhausted)return {...summary(),exhausted:false,reason:result.reason};
  completedSeconds++;lastWindow=label;
  if(second===finish)break;
  if(users.size>=RECOVERY_USER_LIMIT){
   log('Participant limit reached | '+users.size+' users | completed seconds: '+completedSeconds);
   return {...summary(),exhausted:false,limitReached:true,reason:'participant-limit-reached'};
  }
 }
 log('Completed all seconds | '+users.size+' users | pages: '+pages+' | requests: '+requests);
 return {...summary(),exhausted:true};
}

// Launch only after the early snapshot, without blocking the final browser schedule.
// Allow time for the recent search index to settle and for the end_time to be in the past.
export async function checkEarlyOfficial(report,target,cutoff,c,{wait=async()=>{},run=supplementOfficial,log=()=>{}}={}){
 const end=Math.floor(target/1000)*1000+1000;
 try{
  log('Index wait until '+new Date(end+INDEX_DELAY_MS).toISOString());
  await wait(end+INDEX_DELAY_MS);
  log('Starting official supplement');
  const {rows,exhausted=true,...summary}=await run(report,target,cutoff,c,{log});
  return {rows,metadata:{state:exhausted?'completed':summary.pages>0?'partial':'failed',added:rows.length,...summary}};
 }catch(e){
  const reason=e instanceof Error?e.message:'Official search failed';
  log('Supplement failed: '+reason);
  return {rows:[],metadata:{state:'failed',reason}};
 }
}

// Supplementation is optional: only the primary final search determines completeness.
export function applyOfficialSupplement(primary,official){
 if(!['completed','partial'].includes(official.metadata.state))return primary;
 return {...primary,rows:mergeSearchRows(official.rows,primary.rows)};
}

// Full-window recovery must not exclude users: later posts can change their rank.
export async function recoverOfficial(primary,target,cutoff,c,{run=supplementOfficial,wait=async()=>{},log=()=>{}}={}){
 try{
  await wait(Math.floor(cutoff/1000)*1000+1000+INDEX_DELAY_MS);
  const {rows,exhausted,...summary}=await run({ranking:[]},target,cutoff,c,{fullWindow:true,log});
  return {result:{...primary,rows:mergeSearchRows(primary.rows,rows),exhausted,limitReached:summary.limitReached===true,reason:exhausted?null:summary.reason??'official-fallback-incomplete',pages:primary.pages+summary.pages},metadata:{state:exhausted?'completed':summary.limitReached?'limited':summary.pages>0?'partial':'failed',...summary}};
 }catch(e){return {result:primary,metadata:{state:'failed',reason:e instanceof Error?e.message:'Official fallback failed'}};}
}
export async function warnOfficialFallback(day,{url=process.env.DISCORD_WEBHOOK_URL,fetcher=fetch}={}){
 if(!url)return false;
 try{
  const response=await fetcher(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({content:'334Ranker '+day+': 本検索が未完了のため公式APIによる全期間の再検索を開始します。',allowed_mentions:{parse:[]}}),redirect:'error',signal:AbortSignal.timeout(10000)});
  return response.ok;
 }catch{return false;}
}
