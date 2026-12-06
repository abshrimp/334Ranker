import {test} from 'node:test';import assert from 'node:assert/strict';
import {SearchClient,searchQuery,parsePage} from '../src/search.mjs';
import {windowFor,EPOCH} from '../src/collector.mjs';
import {rankLive} from '../src/live-ranking.mjs';
import {settings} from '../src/settings.mjs';
const d={operation:'SearchTimeline',queryId:'synthetic_test_query_id',variables:{count:20,querySource:'typed_query',product:'Latest'},features:{test_feature:true}};
const day='2026-12-06',start=windowFor(day).start;
const id=(ms)=>String((BigInt(ms)-EPOCH)<<22n);
const tweet=(ms,user='123',text='334')=>({content:{itemContent:{tweet_results:{result:{__typename:'Tweet',rest_id:id(ms),legacy:{user_id_str:user,full_text:text},core:{user_results:{result:{core:{screen_name:'example'}}}}}}}}});
const cursor=(v)=>({content:{cursorType:'Bottom',value:v}});
const body=(entries)=>({data:{search_by_raw_query:{search_timeline:{timeline:{instructions:[{type:'TimelineAddEntries',entries}]}}}}});
const response=(b,status=200)=>new Response(JSON.stringify(b),{status,headers:{'content-type':'application/json'}});
const opts={transactionId:async(method,path)=>{
 assert.equal(method,'GET');
 assert.ok(path.endsWith('/SearchTimeline'));
 return 'mock-transaction-id';
},bearer:'authorized-test',authToken:'mock',csrfToken:'mock'};
test('exact 60-second window and query',()=>{assert.equal(windowFor(day).end-start,60000);assert.match(searchQuery(day),new RegExp(`since_time:${start/1000} until_time:${start/1000+60}`))});
test('page extraction and cursor',()=>{const p=parsePage(body([tweet(start),cursor('next')]));assert.equal(p.rows.length,1);assert.equal(p.next,'next')});
test('pagination, no challenge headers',async()=>{let n=0;const client=new SearchClient(d,{...opts,fetcher:async(u,o)=>{n++;assert.equal(o.redirect,'manual');assert.equal(u.origin,'https://x.com');assert.ok(!o.headers.Cookie.includes('cf_clearance'));assert.equal(o.headers['x-client-transaction-id'],'mock-transaction-id');const v=JSON.parse(u.searchParams.get('variables'));assert.equal(v.rawQuery,searchQuery(day));if(n===1)return response(body([tweet(start),cursor('abc')]));assert.equal(v.cursor,'abc');return response(body([tweet(start+1,'456')]))}});const r=await client.search(day);assert.equal(r.pages,2);assert.equal(r.rows.length,2);assert.equal(r.exhausted,true)});
for(const status of [401,403,429])test(`stop on ${status}`,async()=>{let n=0;const c=new SearchClient(d,{...opts,fetcher:async()=>{n++;return response({},status)}});await assert.rejects(c.search(day),e=>e.status===status);assert.equal(n,1)});
test('repeated cursor is incomplete',async()=>{const c=new SearchClient(d,{...opts,fetcher:async()=>response(body([cursor('same')]))});assert.equal((await c.search(day)).exhausted,false)});
test('ranking bounds, exact text and user dedup using live ranking',()=>{const rows=parsePage(body([tweet(start-1),tweet(start),tweet(start+1),tweet(start+59999,'456'),tweet(start+60000,'789'),tweet(start+2,'789','334!')])).rows;const r=rankLive(day,rows,start,start+59999,settings({}));assert.equal(r.participants,2);assert.equal(r.validPosts,3);assert.equal(r.ranking[0].elapsedMs,1)});
test('read retries 503 and checkpoints every successful page',async()=>{let n=0;const snapshots=[];const c=new SearchClient(d,{...opts,fetcher:async()=>{n++;if(n===1)return response({},503);return response(body(n===2?[tweet(start),cursor('next')]:[tweet(start+1,'456')]))}});const r=await c.search(day,4,{readAttempts:3,retryBaseMs:0,onPage:async x=>snapshots.push([x.pages,x.rows.length])});assert.equal(n,3);assert.deepEqual(snapshots,[[1,1],[2,2]]);assert.equal(r.exhausted,true);});
test('403 after successful page preserves checkpoint without retry',async()=>{let n=0;let saved;const c=new SearchClient(d,{...opts,fetcher:async()=>++n===1?response(body([tweet(start),cursor('next')])):response({},403)});const r=await c.search(day,4,{readAttempts:3,retryBaseMs:0,keepPartial:true,onPage:async x=>{saved=x.pages}});assert.equal(n,2);assert.equal(saved,1);assert.equal(r.rows.length,1);assert.equal(r.exhausted,false);assert.equal(r.reason,'http-403');});

test('first-page failures expose bounded diagnostics without leaking response messages',async()=>{
 for(const [res,expected] of [
  [response({},403),{kind:'http-error',httpStatus:403}],
  [response({},429),{kind:'http-error',httpStatus:429}],
  [response({errors:[{code:123,message:'private data'}]}),{kind:'graphql-error',httpStatus:200,graphqlErrorCount:1,graphqlCodes:[123],graphqlCategories:['unclassified'],hasData:false}],
  [response({data:{}}),{kind:'missing-timeline',httpStatus:200}],
  [new Response('<html>private data</html>',{headers:{'content-type':'text/html'}}),{kind:'non-json-response',httpStatus:200}],
  [new Response('invalid private data',{headers:{'content-type':'application/json'}}),{kind:'invalid-json',httpStatus:200}]
 ]){
  let n=0;const c=new SearchClient(d,{...opts,fetcher:async()=>{n++;return res}});
  const r=await c.search(day,4,{readAttempts:3,retryBaseMs:0,keepPartial:true});
  assert.equal(n,1);assert.equal(r.pages,0);assert.equal(r.exhausted,false);assert.deepEqual(r.diagnostic,expected);assert.ok(!JSON.stringify(r).includes('private data'));
 }
});

test('GraphQL errors without numeric codes are safely classified and never retried',async()=>{
 const payload={data:{private:'private data'},errors:[{message:'Feature validation failed: private data',extensions:{code:'GRAPHQL_VALIDATION_FAILED'}},{message:'Too many requests: private data',extensions:{code:'88'}},{message:'private data',extensions:{classification:'FORBIDDEN'}},{message:'private data',extensions:{code:'PRIVATE_DATA'}}]};
 let n=0;const c=new SearchClient(d,{...opts,fetcher:async()=>{n++;return response(payload)}});
 const r=await c.search(day,4,{readAttempts:3,retryBaseMs:0,keepPartial:true});
 assert.equal(n,1);assert.equal(r.exhausted,false);assert.equal(r.pages,0);assert.deepEqual(r.diagnostic,{kind:'graphql-error',httpStatus:200,graphqlErrorCount:4,graphqlCodes:[88],graphqlCategories:['feature-validation','query-validation','rate-limit','access-denied','unclassified'],hasData:true});
 assert.ok(!JSON.stringify(r).toLowerCase().includes('private'));
});
