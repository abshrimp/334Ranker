import {test} from 'node:test';import assert from 'node:assert/strict';
import {settings,targetFor,liveQuery,waitUntil} from '../src/settings.mjs';import {rankLive,displayRows} from '../src/live-ranking.mjs';import {EPOCH,graphqlRows} from '../src/collector.mjs';import {rankingHtml} from '../src/render.mjs';import {Publisher} from '../src/publish.mjs';import {claim,deliver} from '../src/delivery.mjs';
const c=settings({}),day='2026-12-07',t=targetFor(day,c);const row=(ms,u,text='334')=>({id:String(((BigInt(t+ms)-EPOCH)<<22n)+BigInt(u)),userId:String(u),username:`u${u}`,displayName:'<sample>',text});
test('millisecond bounds, search buffer excluded, ties, duplicate participant',()=>{const r=rankLive(day,[row(-11,1),row(-10,2),row(-1,3),row(1,4),row(0,5),row(3,5),row(10001,6),row(10000,7),row(2,8,'334!'),row(1,9)],t,t+10000,c);assert.deepEqual(r.ranking.map(x=>[x.elapsedMs,x.rank]),[[1,1],[1,1],[3,3],[10000,4]]);assert.equal(r.validPosts,5);assert.match(liveQuery(t,c),new RegExp(`since_time:${Math.floor((t-10)/1000)}`));assert.ok(!liveQuery(t,c).includes('until_time'));});
test('wait and configurable numbers',async()=>{let now=1000;await waitUntil(3500,{now:()=>now,sleep:async ms=>{now+=ms}});assert.equal(now,3500);assert.equal(settings({TOP_N:'7',SEARCH_WAIT_MS:'8000'}).top,7);assert.throws(()=>settings({PAGE_COUNT:'0'}));});
test('HTML preserves table and escapes display names, shows special rows',async()=>{const r=rankLive(day,[row(0,1),row(2,2),row(334,3)],t,t+10000,c);const x={...c,top:1,specialRank:99};assert.equal(displayRows(r,x).length,2);const html=await rankingHtml(r,x,{avatars:false});assert.match(html,/Result \[sec\]/);assert.match(html,/&lt;sample&gt;/);assert.match(html,/0\.334/);assert.match(html,/2026\/12\/07/);});
test('compact GraphQL tweet details',()=>{const body={data:{search_by_raw_query:{search_timeline:{timeline:{instructions:[{type:'TimelineAddEntries',entries:[{content:{itemContent:{tweet_results:{result:{rest_id:'123',details:{full_text:'334'},core:{user_results:{result:{rest_id:'10',core:{name:'Test',screen_name:'test'}}}}}}}}}]}]}}}}};assert.equal(graphqlRows(body)[0].displayName,'Test');assert.equal(graphqlRows(body)[0].text,'334');});
test('publisher uses dynamic definition and media ID; stop on rejection',async()=>{const calls=[];const p=new Publisher({operation:'CreateTweet',queryId:'abcdefghijklmnopqrstuv',features:{flag:true}},{Authorization:'Bearer mock'},c,async(u,o)=>{calls.push([u,o]);const cmd=new URL(u).searchParams.get('command');if(cmd==='APPEND')return new Response(null,{status:204});return new Response(JSON.stringify(cmd?{media_id_string:'123'}:{data:{create_tweet:{tweet_results:{result:{rest_id:'456'}}}}}),{status:cmd==='INIT'?202:cmd==='FINALIZE'?201:200,headers:{'content-type':'application/json'}})});assert.equal(await p.post("Today's top 30",await p.upload(Buffer.from('fake'))),'456');assert.equal(JSON.parse(calls[3][1].body).variables.media.media_entities[0].media_id,'123');const denied=new Publisher(p.d,p.headers,c,async()=>new Response('',{status:403}));await assert.rejects(denied.post('test'),/403/);});
test('delivery and duplicate claim response',async()=>{const conf={...c,receiver:'https://example.test/api',token:'mock'};let n=0;const fetcher=async(u,o)=>{n++;assert.equal(u.origin,'https://example.test');assert.equal(o.headers.Authorization,'Bearer mock');return new Response('{}',{status:n===1?409:201})};assert.equal(await claim(conf,day,'winner','test',fetcher),false);await deliver(conf,{day},{csv:'test'},'test',fetcher);});
test('supplied CSS palette and original table structure',async()=>{
 const r=rankLive(day,[row(0,1),row(2,2),row(334,3)],t,t+10000,c);
 const html=await rankingHtml(r,c,{avatars:false});
 assert.match(html,/\.s5 \{ background-color:#efefef; \}/);
 assert.match(html,/\.s7 \{ color:#ff7f50; \}/);
 assert.match(html,/\.s8 \{ color:#ff0000; \}/);
 assert.match(html,/\.s9 \{ color:#008000; \}/);
 assert.match(html,/class="s5 s8 time">0\.000/);
 assert.match(html,/class="s3 s7 time">0\.002/);
 assert.match(html,/class="s5 s9 time">0\.334/);
 assert.match(html,/style="width:250px;"/);
 assert.match(html,/style="height:29px"/);
});

test('latest eligible post per user wins regardless of order; same millisecond chooses larger snowflake',()=>{
 const old=row(-9,1),near=row(0,1),late=row(5,1),same={...late,id:String(BigInt(late.id)+1n)},excluded=row(10001,1);
 const r=rankLive(day,[same,near,old,late,excluded,same,row(-8,2),row(-2,2),row(2,2),row(1,3)],t,t+10000,c);
 assert.deepEqual(r.ranking.map(x=>[x.userId,x.elapsedMs,x.rank]),[['3',1,1],['2',2,2],['1',5,3]]);
 assert.equal(r.ranking[2].id,same.id);
 assert.equal(r.validPosts,5);
});

test('full minute window includes both boundaries and excludes earlier and later posts',()=>{
 const r=rankLive(day,[row(-11,1),row(-10,2),row(-1,8),row(0,3),row(10001,4),row(59999,5),row(60000,6),row(61000,7)],t,t+c.endMs,c);
 assert.deepEqual(r.ranking.map(x=>x.elapsedMs),[0,10001,59999]);
 assert.equal(r.participants,3);assert.equal(r.validPosts,3);assert.equal(r.cutoff,new Date(t+59999).toISOString());
});

test('search lead is independent of ranking eligibility even with a larger configured buffer',()=>{
 const conf=settings({SEARCH_START_OFFSET_MS:'-2000'});
 assert.match(liveQuery(t,conf),new RegExp(`since_time:${Math.floor((t-2000)/1000)}`));
 const r=rankLive(day,[row(-2000,1),row(-1,2),row(0,3),row(1,4)],t,t+conf.endMs,conf);
 assert.deepEqual(r.ranking.map(x=>x.elapsedMs),[0,1]);assert.equal(r.validPosts,2);assert.equal(r.participants,2);
});
