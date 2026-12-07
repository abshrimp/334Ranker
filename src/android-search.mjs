import {createHmac,randomBytes} from 'node:crypto';
import {retry,retryAfterMs} from './retry.mjs';
import {graphqlRows} from './collector.mjs';
import {localTimestamp,DEFAULT_TIMEZONE} from './timezone.mjs';

export const QUERY_ID='_O2_dR-6TTDdUfEVOMBBZQ';
export const FEATURES=Object.freeze({
 android_ui_nested_quote_tweet_preview_enabled:false,
 grok_edit_with_grok_button_under_post_include_grok_image_annotation_in_graphql:false,
 grok_translations_android_bio_auto_translation_is_enabled:false,
 grok_translations_community_note_auto_translation_is_enabled:true,
 grok_translations_community_note_translation_is_enabled:true,
 grok_translations_post_auto_translation_is_enabled:true,
 immersive_video_status_linkable_timestamps:true,
 subscriptions_feature_can_gift_premium:false,
 unified_cards_destination_url_params_enabled:true,
 x_elections_post_context_enabled:true,
 x_lite_profile_work_experience_enabled:true,
 x_lite_quick_promote_analytics_banner_enabled:false,
 x_sports_post_context_enabled:true
});
const ENDPOINT=`https://api.x.com/graphql/${QUERY_ID}/SearchTimelineQuery`;
const credentialNames={consumerKey:'X_SEARCH_OAUTH_CONSUMER_KEY',consumerSecret:'X_SEARCH_OAUTH_CONSUMER_SECRET',token:'X_SEARCH_OAUTH_TOKEN',tokenSecret:'X_SEARCH_OAUTH_TOKEN_SECRET'};
const optionalHeaderNames=Object.freeze({
 trustedDeviceId:['X_SEARCH_TRUSTED_DEVICE_ID','Trusted-Device-Id'],
 clientUuid:['X_SEARCH_CLIENT_UUID','X-Client-Uuid'],
 clientDeviceId:['X_SEARCH_CLIENT_DEVICE_ID','X-Twitter-Client-Deviceid'],
 clientAdid:['X_SEARCH_CLIENT_ADID','X-Twitter-Client-Adid'],
 limitAdTracking:['X_SEARCH_LIMIT_AD_TRACKING','X-Twitter-Client-Limit-Ad-Tracking'],
});
function optionalHeaderValue(value,name,key){
 if(value===undefined||value==='')return undefined;
 if(typeof value!=='string'||!value.trim()||/[\x00-\x1f\x7f]/.test(value)||(key==='limitAdTracking'&&!/^[01]$/.test(value)))throw Error(`Invalid ${name}`);
 return value;
}
export function androidCredentials(env=process.env){
 const c={};
 for(const [key,name] of Object.entries(credentialNames)){
  if(typeof env[name]!=='string'||!env[name]||/[\r\n]/.test(env[name]))throw Error(`Missing or invalid ${name}`);
  c[key]=env[name];
 }
 for(const [key,[name]] of Object.entries(optionalHeaderNames)){
  const value=optionalHeaderValue(env[name],name,key);
  if(value!==undefined)c[key]=value;
 }
 return c;
}
const pct=v=>encodeURIComponent(String(v)).replace(/[!'()*]/g,ch=>'%'+ch.charCodeAt(0).toString(16).toUpperCase());
// RFC 5849: sign the decoded query parameters and OAuth parameters, not the realm.
export function oauthHeader(method,url,c,{nonce=randomBytes(24).toString('hex'),timestamp=Math.floor(Date.now()/1000)}={}){
 const u=new URL(url);
 const oauth={oauth_consumer_key:c.consumerKey,oauth_token:c.token,oauth_nonce:nonce,oauth_timestamp:String(timestamp),oauth_signature_method:'HMAC-SHA1',oauth_version:'1.0'};
 const pairs=[...u.searchParams,...Object.entries(oauth)].map(([k,v])=>[pct(k),pct(v)]);
 pairs.sort(([ak,av],[bk,bv])=>ak<bk?-1:ak>bk?1:av<bv?-1:av>bv?1:0);
 const normalized=pairs.map(([k,v])=>`${k}=${v}`).join('&');
 const base=[method.toUpperCase(),u.origin+u.pathname,normalized].map(pct).join('&');
 oauth.oauth_signature=createHmac('sha1',`${pct(c.consumerSecret)}&${pct(c.tokenSecret)}`).update(base).digest('base64');
 return 'OAuth realm="https://api.twitter.com/", '+Object.entries(oauth).map(([k,v])=>`${k}="${pct(v)}"`).join(', ');
}
export function parseAndroidPage(body){
 const instructions=body?.data?.search?.timeline_response?.timeline?.instructions;
 if(!Array.isArray(instructions)||body?.errors?.length)throw new ResponseError('missing-timeline');
 // Reuse the existing top-level tweet normalization, including note tweets.
 const normalized=instructions.map(ins=>({...ins,type:ins.__typename??ins.type, moduleItems:ins.module_items??ins.moduleItems}));
 const rows=graphqlRows({data:{search_by_raw_query:{search_timeline:{timeline:{instructions:normalized}}}}});
 const bottoms=[];let terminated=false;
 function cursor(c){if((c?.cursor_type??c?.cursorType)==='Bottom'&&typeof c.value==='string'&&c.value)bottoms.push(c.value);}
 for(const ins of normalized){
  if(ins.type==='TimelineAddEntries')for(const e of ins.entries??[])cursor(e.content);
  if(ins.type==='TimelineReplaceEntry')cursor(ins.entry?.content);
  if(ins.type==='TimelineTerminateTimeline'&&ins.direction==='Bottom')terminated=true;
 }
 return {rows,next:terminated?null:bottoms.at(-1)??null};
}
class ResponseError extends Error{
 constructor(kind,codes=[]){super('Search response '+kind);this.kind=kind;this.codes=codes;}
}
class HttpError extends Error{
 constructor(status,after){super(`Search HTTP ${status}; stopped`);this.status=status;this.retryAfter=retryAfterMs(after);}
}
function diagnostic(e){
 if(e instanceof HttpError)return {kind:'http-error',httpStatus:e.status};
 if(e instanceof ResponseError)return {kind:e.kind,httpStatus:200,...(e.codes.length?{graphqlCodes:e.codes}:{})};
 if(['TimeoutError','AbortError'].includes(e?.name))return {kind:'timeout'};
 return {kind:e instanceof TypeError?'network-or-processing-error':'request-failed'};
}
export class AndroidSearchClient{
 constructor(credentials,{fetcher=fetch,sign=oauthHeader}={}){
  for(const key of Object.keys(credentialNames))if(typeof credentials?.[key]!=='string'||!credentials[key]||/[\r\n]/.test(credentials[key]))throw Error('Missing or invalid search OAuth credentials');
  this.credentials={...credentials};this.fetcher=fetcher;this.sign=sign;
  this.extraHeaders={};
  for(const [key,[name,header]] of Object.entries(optionalHeaderNames)){
   const value=optionalHeaderValue(credentials[key],name,key);
   if(value!==undefined)this.extraHeaders[header]=value;
  }
 }
 async page(query,cursor,options={}){
  const variables={query,timeline_type:'Latest',query_source:'typed_query',count:options.count??30,cursor:cursor??null,autoplay_enabled:null,context:null,cards_platform:null,include_cta:false};
  const u=new URL(ENDPOINT);
  u.searchParams.set('variables',JSON.stringify(variables));
  u.searchParams.set('features',JSON.stringify(FEATURES));
  const headers={
   Accept:'application/json','Apollo-Require-Preflight':'true',Cookie:'lang=en',
   'User-Agent':'TwitterAndroid/12.49.0-prod.01 (312490001-r-01) sdk_gphone_arm64/11 (Google;sdk_gphone_arm64;google;sdk_gphone_arm64;0;;1;2015)',
   'X-Twitter-Api-Version':'5','X-Twitter-Client':'TwitterAndroid',
   'X-Twitter-Client-Flavor':'beta','X-Twitter-Client-Version':'12.49.0-prod.01',
   'Accept-Language':'en-US','X-Twitter-Client-Language':'en-US','X-Twitter-Active-User':'yes',
   'X-Twitter-Polling':'true','Accept-Encoding':'gzip, deflate, br',
   ...this.extraHeaders,
   Authorization:this.sign('GET',u,this.credentials)
  };
  const r=await this.fetcher(u,{method:'GET',headers,redirect:'manual',signal:AbortSignal.timeout(options.timeoutMs??20000)});
  if(!r.ok)throw new HttpError(r.status,r.headers.get('retry-after'));
  if(!(r.headers.get('content-type')??'').includes('application/json'))throw new ResponseError('non-json-response');
  let body;try{body=await r.json();}catch{throw new ResponseError('invalid-json');}
  if(body?.errors?.length){const codes=[...new Set((Array.isArray(body.errors)?body.errors:[]).slice(0,20).map(e=>e?.code??e?.extensions?.code).filter(v=>Number.isSafeInteger(v)&&v>=0&&v<=999999))];throw new ResponseError('graphql-error',codes);}
  return parseAndroidPage(body);
 }
 async search(day,maxPages=30,options={}){
  if(!Number.isInteger(maxPages)||maxPages<1||maxPages>50)throw Error('MAX_PAGES must be 1–50');
  const query=options.query??(()=>{const start=localTimestamp(day,'03:34:00.000',DEFAULT_TIMEZONE);return `"334" since_time:${start/1000} until_time:${start/1000+60} -filter:retweets`;})();
  const rows=[],seen=new Set();let cursor=null;
  for(let i=0;i<maxPages;i++){
   let p;
   try{p=await retry(()=>this.page(query,cursor,options),{attempts:options.readAttempts??1,baseMs:options.retryBaseMs,maxDelayMs:options.retryMaxDelayMs});}
   catch(e){if(!options.keepPartial)throw e;return {rows,pages:i,exhausted:false,reason:e.status?`http-${e.status}`:'request-failed',diagnostic:diagnostic(e)};}
   rows.push(...p.rows);
   if(options.onPage)await options.onPage({rows,pages:i+1,exhausted:false,reason:'in-progress'});
   if(!p.next)return {rows,pages:i+1,exhausted:true};
   if(seen.has(p.next))return {rows,pages:i+1,exhausted:false,reason:'repeated-cursor'};
   seen.add(p.next);cursor=p.next;
  }
  return {rows,pages:maxPages,exhausted:false,reason:'page-cap'};
 }
}
