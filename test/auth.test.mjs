import {test} from 'node:test';
import assert from 'node:assert/strict';
import {credentialsFor,authHeaders} from '../src/auth.mjs';
import {SearchClient} from '../src/search.mjs';
const env={X_WEB_BEARER:'mock',X_SEARCH_AUTH_TOKEN:'search-auth',X_SEARCH_CSRF_TOKEN:'search-csrf',X_POST_AUTH_TOKEN:'post-auth',X_POST_CSRF_TOKEN:'post-csrf',X_AUTH_TOKEN:'legacy-auth',X_CSRF_TOKEN:'legacy-csrf'};
test('search uses search credentials only',async()=>{
 const fetcher=async(u,o)=>{
  assert.equal(o.headers.Cookie,'auth_token=search-auth; ct0=search-csrf');
  assert.equal(o.headers['x-csrf-token'],'search-csrf');
  return new Response(JSON.stringify({data:{search_by_raw_query:{search_timeline:{timeline:{instructions:[]}}}}}),{headers:{'content-type':'application/json'}});
 };
 const search=new SearchClient({queryId:'abcdefghijklmnopqrstuv',features:{flag:true},operation:'SearchTimeline'},{...credentialsFor('search',env),fetcher});
 await search.page('334',null);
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
