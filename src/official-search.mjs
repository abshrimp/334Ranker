import {snowflake} from './collector.mjs';
import {mergeSearchRows} from './early-search.mjs';

const idValid=x=>typeof x==='string'&&/^[1-9][0-9]{0,19}$/.test(x);
const nameValid=x=>typeof x==='string'&&/^[A-Za-z0-9_]{1,15}$/.test(x)&&!/^[0-9]+$/.test(x);
const size=s=>[...s].length;
export const QUERY_LIMIT=512;
export const PAGE_SIZE=30;
export const PAGE_LIMIT=3;
export const INDEX_DELAY_MS=10000;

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

export function officialPlan(report,target,cutoff,c){
 const start=Math.floor(target/1000)*1000;
 const end=start+1000;
 const boundary=Math.min(cutoff,end-1)-target;
 return {...buildExclusionQuery(c.keyword,report.ranking),
  startTime:new Date(start).toISOString().replace('.000Z','Z'),
  endTime:new Date(end).toISOString().replace('.000Z','Z'),boundary};
}

// Only public posts; no user expansions or automatic paid retries.
export async function supplementOfficial(report,target,cutoff,c,{token=process.env.X_BEARER_TOKEN,fetcher=fetch}={}){
 if(!token)throw Error('Missing X_BEARER_TOKEN for official supplement');
 const plan=officialPlan(report,target,cutoff,c);
 const rows=new Map(),tokens=new Set();
 let next=null,pages=0,received=0;
 const summary=()=>({rows:[...rows.values()],pages,received,excluded:plan.excluded.length,omitted:plan.omitted,queryLength:size(plan.query),boundary:plan.boundary});
 try{
 for(let i=0;i<(c.officialMaxPages??PAGE_LIMIT);i++){
  const url=new URL('https://api.x.com/2/tweets/search/recent');
  const params={query:plan.query,start_time:plan.startTime,end_time:plan.endTime,
    'tweet.fields':'author_id,created_at,note_tweet',max_results:String(PAGE_SIZE),sort_order:'recency'};
  if(next)params.next_token=next;
  url.search=new URLSearchParams(params).toString();
  let response,body;
  try{
   response=await fetcher(url,{headers:{Authorization:'Bearer '+token},redirect:'error',signal:AbortSignal.timeout(c.timeoutMs??20000)});
   if(!response.ok)throw Error('HTTP '+response.status);
   body=await response.json();
  }catch(e){
   throw Error(response&&!response.ok?'Official search HTTP '+response.status:'Official search request failed');
  }
  const data=body?.data??[];
  if(body?.errors?.length||!Array.isArray(data)||!Number.isSafeInteger(body?.meta?.result_count)||body.meta.result_count!==data.length||data.length>PAGE_SIZE)throw Error('Official search response incomplete');
  // Validate the entire page before retaining any rows from it.
  const pageRows=[];
  for(const post of data){
   if(!idValid(post?.id)||!idValid(post?.author_id)||typeof post.text!=='string')throw Error('Invalid official search post');
   if(plan.knownIds.has(post.author_id))continue;
   const elapsed=snowflake(post.id)-target;
   const text=post.note_tweet?.text??post.text;
   if(text!==c.keyword||elapsed<0||elapsed>plan.boundary)continue;
   pageRows.push({id:post.id,userId:post.author_id,text,retweet:false,username:null,displayName:null,avatar:null,source:'official'});
  }
  for(const row of pageRows)rows.set(row.id,row);
  pages++;received+=data.length;
  const cursor=body.meta.next_token;
  if(cursor===undefined||cursor===null){
   return {...summary(),exhausted:true};
  }
  if(typeof cursor!=='string'||!cursor||tokens.has(cursor))throw Error('Invalid official search pagination');
  tokens.add(cursor);next=cursor;
 }
 throw Error('Official search page limit reached before completion');
 }catch(e){
  return {...summary(),exhausted:false,reason:e instanceof Error?e.message:'Official search failed'};
 }
}


// Launch only after the early snapshot, without blocking the final browser schedule.
// Allow time for the recent search index to settle and for the end_time to be in the past.
export async function checkEarlyOfficial(report,target,cutoff,c,{wait=async()=>{},run=supplementOfficial}={}){
 const end=Math.floor(target/1000)*1000+1000;
 try{
  await wait(end+INDEX_DELAY_MS);
  const {rows,exhausted=true,...summary}=await run(report,target,cutoff,c);
  return {rows,metadata:{state:exhausted?'completed':summary.pages>0?'partial':'failed',added:rows.length,...summary}};
 }catch(e){
  return {rows:[],metadata:{state:'failed',reason:e instanceof Error?e.message:'Official search failed'}};
 }
}

// Supplementation is optional: only the primary final search determines completeness.
export function applyOfficialSupplement(primary,official){
 if(!['completed','partial'].includes(official.metadata.state))return primary;
 return {...primary,rows:mergeSearchRows(official.rows,primary.rows)};
}
