import {test} from 'node:test';
import assert from 'node:assert/strict';
import {AndroidSearchClient,androidCredentials,oauthHeader,parseAndroidPage,QUERY_ID,FEATURES} from '../src/android-search.mjs';
const creds={consumerKey:'mock-key',consumerSecret:'mock-secret',token:'mock-token',tokenSecret:'mock-token-secret'};
const day='2026-12-07';
const tweet={content:{__typename:'TimelineTimelineItem',content:{__typename:'TimelineTweet',tweet_results:{result:{__typename:'Tweet',rest_id:'123',details:{full_text:'334',created_at_ms:1},core:{user_results:{result:{rest_id:'456',core:{name:'Example',screen_name:'example'},avatar:{image_url:'https://example.test/avatar.jpg'}}}},quotedPostResults:{result:{rest_id:'999',details:{full_text:'334'}}}}}}}};
const cursor=(type,value)=>({content:{__typename:'TimelineTimelineCursor',cursor_type:type,value}});
const body=(instructions)=>({data:{search:{timeline_response:{timeline:{instructions}}}}});
const add=(...entries)=>({__typename:'TimelineAddEntries',entries});
const replace=(entry)=>({__typename:'TimelineReplaceEntry',entry});
const response=(b,status=200)=>new Response(JSON.stringify(b),{status,headers:{'content-type':'application/json'}});
test('Android response, nested content, replacement cursor and quote exclusion',()=>{
 const p=parseAndroidPage(body([add(tweet,cursor('Bottom','old')),replace(cursor('Top','newer')),replace(cursor('Bottom','next'))]));
 assert.equal(p.next,'next');assert.equal(p.rows.length,1);
 assert.deepEqual(p.rows[0],{id:'123',userId:'456',username:'example',text:'334',retweet:false,displayName:'Example',avatar:'https://example.test/avatar.jpg',source:null});
});
test('GET parameters, fixed features, OAuth header, pagination and checkpoint',async()=>{
 let n=0;const checkpoints=[];
 const client=new AndroidSearchClient(creds,{fetcher:async(u,o)=>{
  n++;assert.equal(u.origin,'https://api.x.com');assert.equal(u.pathname,`/graphql/${QUERY_ID}/SearchTimelineQuery`);
  assert.equal(o.method,'GET');assert.equal(o.redirect,'manual');assert.ok(o.headers.Authorization.startsWith('OAuth realm="https://api.twitter.com/", '));assert.equal(o.headers.Cookie,'lang=en');
  assert.equal(o.headers['X-Twitter-Polling'],'true');assert.equal(o.headers['Accept-Encoding'],'gzip, deflate, br');
  for(const h of ['Trusted-Device-Id','X-Client-Uuid','X-Twitter-Client-Deviceid','X-Twitter-Client-Adid','X-Twitter-Client-Limit-Ad-Tracking'])assert.equal(o.headers[h],undefined);
  assert.deepEqual(JSON.parse(u.searchParams.get('features')),FEATURES);assert.equal(Object.keys(FEATURES).length,13);
  const vars=JSON.parse(u.searchParams.get('variables'));
  assert.deepEqual(vars,{query:'"334" since_time:123 -filter:retweets',timeline_type:'Latest',query_source:'typed_query',count:30,cursor:n===2?'abc+/=':null,autoplay_enabled:null,context:null,cards_platform:null,include_cta:false});
  return response(n===1?body([add(tweet),replace(cursor('Bottom','abc+/='))]):body([add()]));
 }});
 const r=await client.search(day,3,{query:'"334" since_time:123 -filter:retweets',onPage:p=>checkpoints.push(p.pages)});
 assert.equal(r.exhausted,true);assert.equal(r.pages,2);assert.deepEqual(checkpoints,[1,2]);
});
test('signer percent encoding and deterministic signature',()=>{
 const u='https://example.test/search?variables=%7B%22query%22%3A%22a+b%22%7D&features=%7B%7D';
 const h=oauthHeader('GET',u,creds,{nonce:'fixed',timestamp:123});
 assert.match(h,/oauth_signature="2RTzgend0G46F26Pqxkc1HdsxX8%3D"/);
 assert.ok(!h.includes(creds.consumerSecret));assert.ok(!h.includes(creds.tokenSecret));
});
test('credentials fail closed; no legacy credential fallback',()=>{
 assert.throws(()=>androidCredentials({X_WEB_BEARER:'legacy'}),/X_SEARCH_OAUTH_CONSUMER_KEY/);
 assert.deepEqual(androidCredentials({X_SEARCH_OAUTH_CONSUMER_KEY:creds.consumerKey,X_SEARCH_OAUTH_CONSUMER_SECRET:creds.consumerSecret,X_SEARCH_OAUTH_TOKEN:creds.token,X_SEARCH_OAUTH_TOKEN_SECRET:creds.tokenSecret}),creds);
});
test('optional device headers are loaded from env and forwarded unchanged',async()=>{
 const env={X_SEARCH_OAUTH_CONSUMER_KEY:creds.consumerKey,X_SEARCH_OAUTH_CONSUMER_SECRET:creds.consumerSecret,X_SEARCH_OAUTH_TOKEN:creds.token,X_SEARCH_OAUTH_TOKEN_SECRET:creds.tokenSecret,
  X_SEARCH_TRUSTED_DEVICE_ID:'test-trusted',X_SEARCH_CLIENT_UUID:'test-uuid',X_SEARCH_CLIENT_DEVICE_ID:'test-device',X_SEARCH_CLIENT_ADID:'test-adid',X_SEARCH_LIMIT_AD_TRACKING:'0'};
 const c=androidCredentials(env);
 const expected={'Trusted-Device-Id':'test-trusted','X-Client-Uuid':'test-uuid','X-Twitter-Client-Deviceid':'test-device','X-Twitter-Client-Adid':'test-adid','X-Twitter-Client-Limit-Ad-Tracking':'0',Cookie:'lang=en'};
 let calls=0;
 const client=new AndroidSearchClient(c,{fetcher:async(u,o)=>{
  for(const [key,value] of Object.entries(expected))assert.equal(o.headers[key],value);
  return response(++calls===1?body([replace(cursor('Bottom','next'))]):body([add()]));
 }});
 await client.search(day,3);assert.equal(calls,2);
 const empty=androidCredentials({...env,X_SEARCH_CLIENT_UUID:''});
 assert.equal(empty.clientUuid,undefined);
 assert.throws(()=>androidCredentials({...env,X_SEARCH_LIMIT_AD_TRACKING:'2'}),/Invalid X_SEARCH_LIMIT_AD_TRACKING/);
 assert.throws(()=>new AndroidSearchClient({...creds,clientUuid:'test\ninvalid'}),/Invalid X_SEARCH_CLIENT_UUID/);
});
test('only the fixed language cookie is sent',async()=>{
 const c=androidCredentials({X_SEARCH_OAUTH_CONSUMER_KEY:creds.consumerKey,X_SEARCH_OAUTH_CONSUMER_SECRET:creds.consumerSecret,X_SEARCH_OAUTH_TOKEN:creds.token,X_SEARCH_OAUTH_TOKEN_SECRET:creds.tokenSecret,X_SEARCH_COOKIE:'__cf_bm=mock'});
 assert.equal(c.cookie,undefined);
 const client=new AndroidSearchClient({...c,cookie:'__cf_bm=mock'},{fetcher:async(u,o)=>{
  assert.equal(o.headers.Cookie,'lang=en');
  return response(body([add()]));
 }});
 assert.equal((await client.search(day,1)).exhausted,true);
});
for(const status of [401,403,429])test(`HTTP ${status} stops and preserves partial pages`,async()=>{
 let n=0;const client=new AndroidSearchClient(creds,{fetcher:async()=>++n===1?response(body([add(tweet,cursor('Bottom','next'))])):response({},status)});
 const r=await client.search(day,4,{readAttempts:3,retryBaseMs:0,keepPartial:true});
 assert.equal(n,2);assert.equal(r.exhausted,false);assert.equal(r.pages,1);assert.equal(r.rows.length,1);assert.equal(r.diagnostic.httpStatus,status);
});
test('repeated cursor and page limit are not exhaustion',async()=>{
 const c=new AndroidSearchClient(creds,{fetcher:async()=>response(body([replace(cursor('Bottom','same'))]))});
 assert.equal((await c.search(day,3)).reason,'repeated-cursor');assert.equal((await c.search(day,1)).reason,'page-cap');
});
test('transient errors retry; malformed and GraphQL error responses fail closed',async()=>{
 let n=0;const c=new AndroidSearchClient(creds,{fetcher:async()=>++n===1?response({},503):response(body([add()]))});
 assert.equal((await c.search(day,3,{readAttempts:3,retryBaseMs:0})).exhausted,true);assert.equal(n,2);
 for(const [b,kind] of [[{},'missing-timeline'],[{errors:[{code:123,message:'private'}]},'graphql-error']]){
  const client=new AndroidSearchClient(creds,{fetcher:async()=>response(b)});
  const r=await client.search(day,3,{keepPartial:true});assert.equal(r.exhausted,false);assert.equal(r.diagnostic.kind,kind);assert.ok(!JSON.stringify(r).includes('private'));
 }
});
