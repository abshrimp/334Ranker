import {retry,retryAfterMs,sleep} from './retry.mjs';

// Buffer is the sole publishing provider. Never retry a createPost mutation.
const API='https://api.buffer.com';
const UPLOAD='https://uploads.buffer.com/uploads';
const fields='id status externalLink';
const b64=s=>Buffer.from(s,'utf8').toString('base64');
const postId=url=>{
 try{const u=new URL(url);return u.protocol==='https:'&&['x.com','twitter.com','www.x.com','www.twitter.com'].includes(u.hostname)?u.pathname.match(/\/status\/(\d+)(?:\/|$)/)?.[1]:undefined;}catch{return undefined;}
};
// Provider messages are untrusted; never include raw response bodies or credentials.
export function publicationReason(error,c={}){
 let message=String(error?.message??'Unknown publication error');
 for(const value of [c.bufferKey,c.token,c.bufferOrg,c.bufferChannel]){
  if(typeof value==='string'&&value.length)message=message.replaceAll(value,'[redacted]');
 }
 return message.replace(/https?:\/\/[^\s"'<>]+/gi,'[url]')
  .replace(/\bBearer\s+[^\s,;]+/gi,'Bearer [redacted]')
  .replace(/\b(api[_ -]?key|access[_ -]?token|authorization|password|secret)\s*[:=]\s*[^\s,;]+/gi,'$1=[redacted]')
  .replace(/\b[A-Za-z0-9_+\/=.-]{40,}\b/g,'[redacted]')
  .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g,' ').replace(/\s+/g,' ').trim().slice(0,400);
}
function diagnostic(error,stage){
 error.stage=stage;return error;
}
export class Publisher {
 constructor(c,fetcher=fetch,wait=sleep){
  if(!c.bufferKey||!c.bufferOrg||!c.bufferChannel)throw Error('Missing BUFFER_API_KEY, BUFFER_ORGANIZATION_ID or BUFFER_CHANNEL_ID');
  this.c=c;this.fetcher=fetcher;this.wait=wait;this.checked=false;
 }
 async request(url,body,headers={},expected=200){
  const r=await this.fetcher(url,{method:'POST',headers:{Authorization:'Bearer '+this.c.bufferKey,...headers},body,redirect:'error',signal:AbortSignal.timeout(this.c.timeoutMs??20000)});
  if(!r.ok){const e=Error('Buffer HTTP '+r.status+'; stopped');e.status=r.status;e.retryAfter=retryAfterMs(r.headers.get('retry-after'));throw e;}
  if(r.status!==expected||!r.headers.get('content-type')?.includes('application/json'))throw Error('Unexpected Buffer response');
  return await r.json();
 }
 async graphql(query,variables,{stage='graphql',readOnly=false}={}){
  const run=async()=>{
   const j=await this.request(API,JSON.stringify({query,variables}),{'Content-Type':'application/json'});
   if(j.errors?.length||!j.data){
    const details=Array.isArray(j.errors)?j.errors.slice(0,3).map(e=>typeof e?.message==='string'?publicationReason(e,this.c):'Unknown GraphQL error').join('; '):'Missing data';
    const error=Error('Buffer GraphQL request failed; review required'+(details?': '+details:''));
    // Only retry explicitly transient GraphQL errors for read-only operations.
    if(readOnly&&Array.isArray(j.errors)&&j.errors.length&&j.errors.every(e=>['INTERNAL_SERVER_ERROR','SERVICE_UNAVAILABLE','TIMEOUT'].includes(e?.extensions?.code)))error.transientRead=true;
    throw error;
   }
   return j.data;
  };
  try{
   return await (readOnly?retry(run,{attempts:3,baseMs:1000,maxDelayMs:10000,wait:this.wait,shouldRetry:e=>e.transientRead===true||(e.status!==undefined?[500,502,503,504].includes(e.status):e instanceof TypeError||['AbortError','TimeoutError'].includes(e.name)),onRetry:(attempt,ms)=>console.warn('[publish] Buffer '+stage+' temporary failure; retry '+(attempt+1)+'/3 in '+ms+' ms')}):run());
  }catch(e){throw diagnostic(e,stage);}
 }
 async checkChannel(){
  if(this.checked)return;
  const data=await this.graphql('query Channels($org: OrganizationId!) { channels(input: {organizationId: $org}) { id service isDisconnected isLocked } }',{org:this.c.bufferOrg},{stage:'channel-check',readOnly:true});
  const channel=data.channels?.find(x=>x.id===this.c.bufferChannel);
  if(!channel||channel.service!=='twitter'||channel.isDisconnected||channel.isLocked)throw Object.assign(Error('Buffer X channel unavailable; stopped'),{status:403,stage:'channel-check'});
  this.checked=true;
 }
 async upload(png){
  if(!Buffer.isBuffer(png)||!png.length||png.length>5*1024*1024)throw Error('PNG must be between 1 byte and 5 MiB for X');
  await this.checkChannel();
  const asset=await this.request(UPLOAD,png,{
   'Tus-Resumable':'1.0.0','Content-Type':'application/offset+octet-stream',
   'Upload-Length':String(png.length),
   'Upload-Metadata':'filename '+b64('ranking.png')+',organizationId '+b64(this.c.bufferOrg)
  },201);
  if(typeof asset.id!=='string'||!asset.id||asset.status!=='ready'||asset.type!=='image')throw Error('Buffer image upload not confirmed');
  return asset.id;
 }
 async quote(text,postId,username){
  if(typeof postId!=='string'||!/^\d{1,30}$/.test(postId))throw Error('Invalid quoted post ID');
  // Prefer the author's public handle; a post-ID-only URL also works without profile data.
  const author=typeof username==='string'&&/^[A-Za-z0-9_]{1,15}$/.test(username)&&!/^\d+$/.test(username)?username:'i/web';
  return this.post(text.trimEnd()+'\nhttps://x.com/'+author+'/status/'+postId);
 }
 async post(text,mediaId=null){
  await this.checkChannel();
  const input={text,channelId:this.c.bufferChannel,schedulingType:'automatic',mode:'shareNow',assets:mediaId?[{image:{id:mediaId}}]:[],needsApproval:false};
  console.log('[publish] Buffer create-post | '+(mediaId?'image':'text'));
  const data=await this.graphql('mutation CreatePost($input: CreatePostInput!) { createPost(input: $input) { ... on PostActionSuccess { post { '+fields+' } } ... on MutationError { message } } }',{input},{stage:'create-post'});
  let post=data.createPost?.post;
  const bufferId=post?.id;
  if(typeof bufferId!=='string'||!bufferId){
   const detail=typeof data.createPost?.message==='string'?publicationReason(data.createPost,this.c):'';
   throw diagnostic(Error('Buffer rejected or did not confirm post creation; review required'+(detail?': '+detail:'')),'create-post');
  }
  // Buffer's creation response is not proof of delivery. Query only; never replay creation.
  try{
   for(let i=0;i<=5;i++){
    console.log('[publish] Buffer delivery check '+(i+1)+'/6 | '+(['sent','error','draft','needs_approval','pending','scheduled','sending'].includes(post?.status)?post.status:'unconfirmed'));
    if(post?.status==='sent'){
     const id=postId(post.externalLink);if(id)return id;
    }
    if(['error','draft','needs_approval'].includes(post?.status))throw diagnostic(Error('Buffer publication failed or requires approval; review required (status: '+post.status+')'),'delivery-check');
    if(i===5)break;
    await this.wait(Math.min(2000*2**i,12000));
    post=(await this.graphql('query Post($id: PostId!) { post(input: {id: $id}) { '+fields+' } }',{id:bufferId},{stage:'delivery-check',readOnly:true})).post;
    if(post?.id!==bufferId)throw Error('Buffer post lookup uncertain; review required');
   }
   throw Error('Buffer accepted post but X delivery is not confirmed; review required');
  }catch(e){e.bufferId=bufferId;e.stage??='delivery-check';throw e;}
 }
}
