import {test} from 'node:test';
import assert from 'node:assert/strict';
import {credentialsFor,authHeaders} from '../src/auth.mjs';
import {SearchClient} from '../src/search.mjs';
import {Publisher} from '../src/publish.mjs';
const env={X_WEB_BEARER:'mock',X_SEARCH_AUTH_TOKEN:'search-auth',X_SEARCH_CSRF_TOKEN:'search-csrf',X_POST_AUTH_TOKEN:'post-auth',X_POST_CSRF_TOKEN:'post-csrf',X_AUTH_TOKEN:'legacy-auth',X_CSRF_TOKEN:'legacy-csrf'};
test('separate account credentials are used for search, image upload and publication',async()=>{
 const calls=[];
 const fetcher=async(u,o)=>{
  calls.push(o.headers);
  const body=calls.length===1?{data:{search_by_raw_query:{search_timeline:{timeline:{instructions:[]}}}}}:calls.length===2?{media_id_string:'1'}:{data:{create_tweet:{tweet_results:{result:{rest_id:'2'}}}}};
  return new Response(JSON.stringify(body),{headers:{'content-type':'application/json'}});
 };
 const def={queryId:'abcdefghijklmnopqrstuv',features:{flag:true}};
 const search=new SearchClient({...def,operation:'SearchTimeline'},{...credentialsFor('search',env),fetcher});
 const pub=new Publisher({...def,operation:'CreateTweet'},authHeaders(credentialsFor('post',env)),{timeoutMs:1000,mediaUrl:'https://upload.twitter.com/1.1/media/upload.json'},fetcher);
 await search.page('334',null);await pub.post('test',await pub.upload(Buffer.from('mock')));
 assert.deepEqual(calls.map(h=>h.Cookie),['auth_token=search-auth; ct0=search-csrf','auth_token=post-auth; ct0=post-csrf','auth_token=post-auth; ct0=post-csrf']);
 assert.deepEqual(calls.map(h=>h['x-csrf-token']),['search-csrf','post-csrf','post-csrf']);
});
test('legacy pair is search-only; incomplete explicit pairs fail without fallback',()=>{
 const legacy={X_WEB_BEARER:'mock',X_AUTH_TOKEN:'legacy-auth',X_CSRF_TOKEN:'legacy-csrf'};
 assert.equal(credentialsFor('search',legacy).authToken,'legacy-auth');
 assert.throws(()=>credentialsFor('post',legacy),/Missing post credentials/);
 assert.throws(()=>credentialsFor('search',{...legacy,X_SEARCH_AUTH_TOKEN:'partial'}),/Missing search credentials/);
 assert.throws(()=>credentialsFor('post',{...env,X_POST_CSRF_TOKEN:''}),/Missing post credentials/);
 assert.throws(()=>authHeaders({...credentialsFor('post',env),authToken:'bad;cookie'}),/Invalid credentials format/);
});
test('the same account is allowed only by explicit post configuration',()=>{
 const same={...env,X_POST_AUTH_TOKEN:env.X_SEARCH_AUTH_TOKEN,X_POST_CSRF_TOKEN:env.X_SEARCH_CSRF_TOKEN};
 assert.deepEqual(authHeaders(credentialsFor('post',same)),authHeaders(credentialsFor('search',same)));
});
