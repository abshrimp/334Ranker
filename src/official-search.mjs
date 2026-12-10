import {snowflake} from './collector.mjs';

const idValid=x=>typeof x==='string'&&/^[1-9][0-9]{0,19}$/.test(x);
const nameValid=x=>typeof x==='string'&&/^[A-Za-z0-9_]{1,15}$/.test(x)&&!/^[0-9]+$/.test(x);
const size=s=>[...s].length;
export const QUERY_LIMIT=512;
export const PAGE_SIZE=30;
export const PAGE_LIMIT=3;

// Prefer the stable user ID on ties; all-digit handles are ambiguous.
export function exclusionIdentifier(row){
 const id=idValid(row.userId)?row.userId:null;
 const name=nameValid(row.username)?row.username:null;
 return id&&name?(name.length<id.length?name:id):id??name;
}

export function buildExclusionQuery(keyword,ranking,boundary){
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
  return {id:row.userId,identifier,priority:row.elapsedMs<=boundary?0:1};
 }).sort((a,b)=>a.priority-b.priority||a.identifier.length-b.identifier.length||a.id.localeCompare(b.id));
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
 const top=report.ranking.filter(row=>row.rank<=c.top);
 const boundary=report.participants>=c.top&&top.length?Math.min(cutoff-target,top.at(-1).elapsedMs):cutoff-target;
 const start=Math.floor(target/1000)*1000;
 const end=(Math.floor((target+boundary)/1000)+1)*1000;
 return {...buildExclusionQuery(c.keyword,report.ranking,boundary),
  startTime:new Date(start).toISOString().replace('.000Z','Z'),
  endTime:new Date(end).toISOString().replace('.000Z','Z'),boundary};
}

// Only public posts; no user expansions or automatic paid retries.
export async function supplementOfficial(report,target,cutoff,c,{token=process.env.X_BEARER_TOKEN,fetcher=fetch}={}){
 if(!token)throw Error('Missing X_BEARER_TOKEN for official supplement');
 const plan=officialPlan(report,target,cutoff,c);
 const rows=new Map(),tokens=new Set();
 let next=null,pages=0,received=0;
 for(let i=0;i<PAGE_LIMIT;i++){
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
  pages++;received+=data.length;
  for(const post of data){
   if(!idValid(post?.id)||!idValid(post?.author_id)||typeof post.text!=='string')throw Error('Invalid official search post');
   if(plan.knownIds.has(post.author_id))continue;
   const elapsed=snowflake(post.id)-target;
   const text=post.note_tweet?.text??post.text;
   if(text!==c.keyword||elapsed<0||elapsed>plan.boundary)continue;
   rows.set(post.id,{id:post.id,userId:post.author_id,text,retweet:false,username:null,displayName:null,avatar:null,source:'official'});
  }
  const cursor=body.meta.next_token;
  if(cursor===undefined||cursor===null){
   return {rows:[...rows.values()],pages,received,excluded:plan.excluded.length,omitted:plan.omitted,queryLength:size(plan.query),boundary:plan.boundary};
  }
  if(typeof cursor!=='string'||!cursor||tokens.has(cursor))throw Error('Invalid official search pagination');
  tokens.add(cursor);next=cursor;
 }
 throw Error('Official search page limit reached before completion');
}
