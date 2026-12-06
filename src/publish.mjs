import {createHash} from 'node:crypto';
import {generateTransactionId} from './transaction.mjs';
import {retryAfterMs} from './retry.mjs';
// Authorized X access only; no challenge-cookie reuse. Public post creation is never retried.



export class Publisher {
 constructor(definition,headers,c,fetcher=fetch,transactionId=fetcher===fetch?generateTransactionId:null){if(definition?.operation!=='CreateTweet'||!/^[-_\w]{20,64}$/.test(definition.queryId)||!definition.features)throw Error('Invalid CreateTweet definition');if(definition.fieldToggles!==undefined&&(!definition.fieldToggles||typeof definition.fieldToggles!=='object'||Array.isArray(definition.fieldToggles)||Object.entries(definition.fieldToggles).some(([k,v])=>!/^[A-Za-z_][A-Za-z0-9_]{0,199}$/.test(k)||['__proto__','constructor','prototype'].includes(k)||typeof v!=='boolean')))throw Error('Invalid CreateTweet field toggles');this.d=definition;this.headers=headers;this.c=c;this.fetcher=fetcher;this.transactionId=transactionId;}
 async request(url,body,headers={},expectedStatus){
  const requestHeaders={
   ...this.headers,
   'referer':'https://x.com/search?q=3&src=typed_query',
   'sec-ch-ua':'"Chromium";v="158", "Not.A/Brand";v="24", "Google Chrome";v="158"',
   'sec-ch-ua-mobile':'?0',
   'sec-ch-ua-platform':'"macOS"',
   'user-agent':'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36',
   ...(this.transactionId &&
     new URL(url).pathname.endsWith('/CreateTweet') ? {
    'x-client-transaction-id':
      await this.transactionId('POST',new URL(url).pathname)
   } : {}),
   'x-twitter-active-user':'yes',
   'x-twitter-auth-type':'OAuth2Session',
   'x-twitter-client-language':'ja',
   ...headers
  };
  const r=await this.fetcher(url,{
   method:'POST',
   headers:requestHeaders,
   body,
   redirect:'manual',
   signal:AbortSignal.timeout(this.c.timeoutMs)
  });
  if(!r.ok){const e=Error(`Publish HTTP ${r.status}; stopped`);e.status=r.status;e.retryAfter=retryAfterMs(r.headers.get('retry-after'));throw e;}
  if(expectedStatus!==undefined&&r.status!==expectedStatus)throw Error(`Unexpected upload HTTP ${r.status}; expected ${expectedStatus}`);
  if(expectedStatus===204)return null; // APPEND has no body, even when Content-Type is text/html.
  if(!(r.headers.get('content-type')??'').includes('application/json'))throw Error('Unexpected publish response');
  const j=await r.json();if(j.errors?.length)throw Error('Publish API returned errors');return j;
 }
 async post(text,mediaId=null){const variables={tweet_text:text,media:{media_entities:mediaId?[{media_id:mediaId,tagged_users:[]}]:[],possibly_sensitive:false},semantic_annotation_ids:[],disallowed_reply_options:null,semantic_annotation_options:{source:'Profile'}};const body=JSON.stringify({variables,features:this.d.features,queryId:this.d.queryId,...(Object.keys(this.d.fieldToggles??{}).length?{fieldToggles:this.d.fieldToggles}:{})});const j=await this.request(`https://x.com/i/api/graphql/${this.d.queryId}/CreateTweet`,body,{'content-type':'application/json'});const t=j?.data?.create_tweet?.tweet_results?.result;const id=t?.rest_id??t?.tweet?.rest_id??t?.legacy?.id_str;if(!/^\d+$/.test(id??''))throw Error('Post result uncertain; review required');return id;}
 async upload(png){
  const u=new URL(this.c.mediaUrl);
  if(!['https://upload.twitter.com','https://x.com','https://upload.x.com'].includes(u.origin)||!['/1.1/media/upload.json','/i/api/1.1/media/upload.json','/i/media/upload.json'].includes(u.pathname)||u.search||u.hash||u.username||u.password)throw Error('Unapproved media upload URL');
  if(!Buffer.isBuffer(png)||!png.length)throw Error('Missing PNG data');
  const chunk=this.c.mediaChunkBytes??1048576;
  if(!Number.isSafeInteger(chunk)||chunk<1||chunk>5242880)throw Error('Invalid MEDIA_CHUNK_BYTES');
  const url=params=>{const next=new URL(u);for(const [k,v] of Object.entries(params))next.searchParams.set(k,String(v));return next.href;};
  const init=await this.request(url({command:'INIT',total_bytes:png.length,media_type:'image/png',media_category:'tweet_image'}),undefined,{},202);
  const id=init?.media_id_string;
  if(typeof id!=='string'||!/^\d+$/.test(id))throw Error('Media INIT result uncertain');
  for(let offset=0,index=0;offset<png.length;offset+=chunk,index++){
   const f=new FormData();
   f.append('media',new Blob([png.subarray(offset,offset+chunk)],{type:'application/octet-stream'}),'blob');
   await this.request(url({command:'APPEND',media_id:id,segment_index:index}),f,{},204);
  }
  const done=await this.request(url({command:'FINALIZE',media_id:id,original_md5:createHash('md5').update(png).digest('hex')}),undefined,{},201);
  if(done?.media_id_string!==id)throw Error('Media FINALIZE result uncertain');
  if(done.processing_info&&done.processing_info.state!=='succeeded')throw Error('Media processing not confirmed; stopped');
  return id;
 }
}
