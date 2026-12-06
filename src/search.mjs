import {generateTransactionId} from './transaction.mjs';
import {authHeaders} from './auth.mjs';
import {retry,retryAfterMs} from './retry.mjs';
import {windowFor,graphqlRows} from './collector.mjs';
export function searchQuery(day){const {start,end}=windowFor(day);return `"334" since_time:${start/1000} until_time:${end/1000} -filter:retweets`;}
export function validateDefinition(d){
 if(d?.operation!=='SearchTimeline'||!/^[-_A-Za-z0-9]{10,100}$/.test(d.queryId)||!d.features||Object.keys(d.features).length===0||Object.values(d.features).some(v=>typeof v!=='boolean'))throw Error('Invalid SearchTimeline definition');
 if(d.fieldToggles!==undefined&&(!d.fieldToggles||typeof d.fieldToggles!=='object'||Array.isArray(d.fieldToggles)||Object.entries(d.fieldToggles).some(([k,v])=>!/^[A-Za-z_][A-Za-z0-9_]{0,199}$/.test(k)||['__proto__','constructor','prototype'].includes(k)||typeof v!=='boolean')))throw Error('Invalid SearchTimeline field toggles');
 return d;
}
export function parsePage(body){
 const rows=graphqlRows(body), instructions=body.data.search_by_raw_query.search_timeline.timeline.instructions;
 const bottoms=[];let terminated=false;
 function cursor(c){if(c?.cursorType==='Bottom'&&typeof c.value==='string'&&c.value)bottoms.push(c.value);}
 for(const ins of instructions){
  if(ins.type==='TimelineAddEntries')for(const e of ins.entries??[])cursor(e.content);
  if(ins.type==='TimelineReplaceEntry')cursor(ins.entry?.content);
  if(ins.type==='TimelineTerminateTimeline'&&ins.direction==='Bottom')terminated=true;
 }
 return {rows,next:terminated?null:bottoms.at(-1)??null};
}
// Bounded diagnostics: never record headers, URLs, bodies or arbitrary error messages.
class SearchResponseError extends Error {
 constructor(kind,details={}){super('Search response '+kind);this.kind=kind;this.details=details;}
}
// Never emit raw error messages, paths, extensions or other response data.
const errorCategories=[
 ['authentication',/\b(?:unauthenticated|unauthorized|authentication|not logged in|invalid (?:access )?token|expired (?:session|token)|login required)\b/i],
 ['access-denied',/\b(?:forbidden|permission denied|access denied|not authorized|not permitted|account suspended|account locked)\b/i],
 ['rate-limit',/\b(?:rate[ _-]?limit(?:ed|ing)?|too many requests|resource exhausted)\b/i],
 ['feature-validation',/\b(?:feature(?:s| switch(?:es)?)?|field[ _-]?toggle(?:s)?)\b/i],
 ['query-validation',/\b(?:graphql[ _-]?(?:validation|parse)[ _-]?failed|bad[ _-]?user[ _-]?input|bad[ _-]?request|invalid (?:query|variable|argument|parameter)|missing (?:required )?(?:variable|argument|parameter)|validation error|cannot query field|unknown operation|persisted[ _-]?query[ _-]?not[ _-]?found)\b/i],
 ['service-error',/\b(?:internal[ _-]?(?:server[ _-]?)?error|service[ _-]?unavailable|temporarily unavailable|over capacity|timeout)\b/i]
];
function graphqlDiagnostic(body){
 const errors=Array.isArray(body?.errors)?body.errors:[],codes=new Set(),categories=new Set();
 for(const e of errors.slice(0,20)){
  for(const v of [e?.code,e?.extensions?.code]){
   const n=typeof v==='string'&&/^\d{1,6}$/.test(v)?Number(v):v;
   if(Number.isSafeInteger(n)&&n>=0&&n<=999999)codes.add(n);
  }
  const signals=[e?.code,e?.extensions?.code,e?.extensions?.classification,e?.kind,e?.message].filter(v=>typeof v==='string').map(v=>v.slice(0,2000).replace(/_/g,' '));
  const matched=errorCategories.filter(([,pattern])=>signals.some(v=>pattern.test(v))).map(([category])=>category);
  if(matched.length)for(const category of matched)categories.add(category);
  else categories.add('unclassified');
 }
 return {graphqlErrorCount:errors.length,...(codes.size?{graphqlCodes:[...codes]}:{}),graphqlCategories:[...categories],hasData:body?.data!=null};
}
function searchDiagnostic(e){
 if(e instanceof SearchError)return {kind:'http-error',httpStatus:e.status};
 if(e instanceof SearchResponseError)return {kind:e.kind,httpStatus:200,...e.details};
 if(e?.name==='TimeoutError'||e?.name==='AbortError')return {kind:'timeout'};
 if(e instanceof TypeError)return {kind:'network-or-processing-error'};
 return {kind:'request-failed'};
}
export class SearchError extends Error{
 constructor(status,retryAfter){super(`Search HTTP ${status}${retryAfter?' (retry-after: '+retryAfter+')':''}; stopped`);this.status=status;this.retryAfter=retryAfterMs(retryAfter);}
}
// Only for explicitly authorized direct HTTP access. No challenge cookie replay.
// Access denials and rate limits are never retried.


export class SearchClient{
 constructor(definition,{bearer,authToken,csrfToken,fetcher=fetch,transactionId=fetcher===fetch?generateTransactionId:null}={}){
  this.d=validateDefinition(definition);this.fetcher=fetcher;this.transactionId=transactionId;
  this.headers=authHeaders({bearer,authToken,csrfToken});
 }
 async page(query,cursor,options={}){
  const variables={...this.d.variables,rawQuery:query,count:options.count??20,product:'Latest'};delete variables.cursor;if(cursor)variables.cursor=cursor;
  const u=new URL(`https://x.com/i/api/graphql/${this.d.queryId}/SearchTimeline`);u.searchParams.set('variables',JSON.stringify(variables));u.searchParams.set('features',JSON.stringify(this.d.features));
  if(Object.keys(this.d.fieldToggles??{}).length)u.searchParams.set('fieldToggles',JSON.stringify(this.d.fieldToggles));
  const headers={
   ...this.headers,
   'content-type':'application/json',
   'referer':'https://x.com/search?q=3&src=typed_query',
   'sec-ch-ua':'"Chromium";v="158", "Not.A/Brand";v="24", "Google Chrome";v="158"',
   'sec-ch-ua-mobile':'?0',
   'sec-ch-ua-platform':'"macOS"',
   'user-agent':'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36',
   ...(this.transactionId ? {
    'x-client-transaction-id':
      await this.transactionId('GET',u.pathname)
   } : {}),
   'x-twitter-active-user':'yes',
   'x-twitter-auth-type':'OAuth2Session',
   'x-twitter-client-language':'ja'
  };
  const r=await this.fetcher(u,{method:'GET',headers,redirect:'manual',signal:AbortSignal.timeout(options.timeoutMs??20000)});
  if(!r.ok){
   let body = '';
   let codes = [];

   try {
    body = await r.text();
    const data = JSON.parse(body);
    if(Array.isArray(data.errors)){
     codes = data.errors
      .map(e => e.code)
      .filter(c => Number.isInteger(c));
    }
   } catch {}

   console.warn('SearchTimeline HTTP diagnostic:', JSON.stringify({
    status: r.status,
    contentType: r.headers.get('content-type'),
    bodyBytes: Buffer.byteLength(body),
    graphqlCodes: codes,
    cloudflareChallenge: r.headers.get('cf-mitigated') === 'challenge',
    retryAfter: r.headers.get('retry-after'),
    commit: process.env.GITHUB_SHA ?? 'local'
   }));

   throw new SearchError(r.status,r.headers.get('retry-after'));
  }
  if(!(r.headers.get('content-type')??'').includes('application/json'))throw new SearchResponseError('non-json-response');
  let body;try{body=await r.json();}catch{throw new SearchResponseError('invalid-json');}
  if(body?.errors?.length)throw new SearchResponseError('graphql-error',graphqlDiagnostic(body));
  if(!Array.isArray(body?.data?.search_by_raw_query?.search_timeline?.timeline?.instructions))throw new SearchResponseError('missing-timeline');
  return parsePage(body);
 }
 async search(day,maxPages=30,options={}){
  if(!Number.isInteger(maxPages)||maxPages<1||maxPages>50)throw Error('MAX_PAGES must be 1–50');
  const query=options.query??searchQuery(day),rows=[],seen=new Set();let cursor=null;
  for(let i=0;i<maxPages;i++){
   let p;try{p=await retry(()=>this.page(query,cursor,options),{attempts:options.readAttempts??1,baseMs:options.retryBaseMs,maxDelayMs:options.retryMaxDelayMs})}catch(e){if(!options.keepPartial)throw e;return {rows,pages:i,exhausted:false,reason:e.status?`http-${e.status}`:"request-failed",diagnostic:searchDiagnostic(e)}}rows.push(...p.rows);
   if(options.onPage)await options.onPage({rows,pages:i+1,exhausted:false,reason:'in-progress'});
   if(!p.next)return {rows,pages:i+1,exhausted:true};
   if(seen.has(p.next))return {rows,pages:i+1,exhausted:false,reason:'repeated-cursor'};
   seen.add(p.next);cursor=p.next;
  }
  return {rows,pages:maxPages,exhausted:false,reason:'page-cap'};
 }
}
