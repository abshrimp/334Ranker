import {test} from 'node:test';import assert from 'node:assert/strict';
import {settings,targetFor,liveQuery,waitUntil} from '../src/settings.mjs';import {rankLive,displayRows} from '../src/live-ranking.mjs';import {EPOCH} from '../src/collector.mjs';import {rankingModel,layout} from '../src/render.mjs';import {claim,deliver} from '../src/delivery.mjs';
const c=settings({}),day='2026-12-07',t=targetFor(day,c);const row=(ms,u,text='334')=>({id:String(((BigInt(t+ms)-EPOCH)<<22n)+BigInt(u)),userId:String(u),username:`u${u}`,displayName:'<sample>',text});
test('millisecond bounds, search buffer excluded, ties, duplicate participant',()=>{const r=rankLive(day,[row(-11,1),row(-10,2),row(-1,3),row(1,4),row(0,5),row(3,5),row(10001,6),row(10000,7),row(2,8,'334!'),row(1,9)],t,t+10000,c);assert.deepEqual(r.ranking.map(x=>[x.elapsedMs,x.rank]),[[1,1],[1,1],[3,3],[10000,4]]);assert.equal(r.validPosts,5);assert.match(liveQuery(t,c),new RegExp(`since_time:${Math.floor((t-10)/1000)}`));assert.match(liveQuery(t,c),new RegExp(`until_time:${Math.ceil((t+c.endMs+1)/1000)}`));});
test('wait and configurable numbers',async()=>{let now=1000;await waitUntil(3500,{now:()=>now,sleep:async ms=>{now+=ms}});assert.equal(now,3500);assert.equal(settings({TOP_N:'7',SEARCH_WAIT_MS:'8000'}).top,7);assert.throws(()=>settings({X_SEARCH_MAX_SCROLL:'-1'}));});
test('native model preserves special rows, literal names and date',async()=>{const r=rankLive(day,[row(0,1),row(2,2),row(334,3)],t,t+10000,c);const x={...c,top:1,specialRank:99};assert.equal(displayRows(r,x).length,2);const model=await rankingModel(r,x,{avatars:false});assert.equal(model.rows.length,2);assert.equal(model.rows[0].name,'<sample>');assert.equal(model.rows[1].result,'0.334');assert.match(model.title,/2026\/12\/07/);});
test('delivery and duplicate claim response',async()=>{const conf={...c,receiver:'https://example.test/api',token:'mock'};let n=0;const fetcher=async(u,o)=>{n++;assert.equal(u.origin,'https://example.test');assert.equal(o.headers.Authorization,'Bearer mock');return new Response('{}',{status:n===1?409:201})};assert.equal(await claim(conf,day,'winner','test',fetcher),false);await deliver(conf,{day},{csv:'test'},'test',fetcher);});
test('native model keeps original palette and geometry',async()=>{
 const r=rankLive(day,[row(0,1),row(2,2),row(334,3)],t,t+10000,c);
 const m=await rankingModel(r,c,{avatars:false});
 assert.deepEqual(m.rows.map(r=>[r.background,r.resultColor,r.result]),[['#efefef','#ff0000','0.000'],['#ffffff','#ff7f50','0.002'],['#efefef','#008000','0.334']]);
 assert.deepEqual(layout.columns,[45,35,250,170,89]);assert.equal(layout.width,589);assert.equal(layout.rowHeight,29);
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

test('new rankings use elapsedMs without redundant distanceMs',()=>{const r=rankLive(day,[row(1,1),row(1,2),row(2,3)],t,t+10000,c);assert.deepEqual(r.ranking.map(x=>[x.elapsedMs,x.rank]),[[1,1],[1,1],[2,3]]);assert.ok(r.ranking.every(x=>!Object.hasOwn(x,'distanceMs')));});

test('flying posts preserve actual second-rounded search bounds, multiple attempts and valid posts from the same user',()=>{
 const first=row(-10,1),second=row(-1,1),valid=row(0,1);
 const r=rankLive(day,[row(-1001,2),row(-1000,2),row(-999,2),first,second,first,valid,row(-5,3),row(-4,4,'334!'),{...row(-3,5),retweet:true},row(1,6)],t,t+c.endMs,c);
 assert.deepEqual(r.flyingPosts.map(x=>[x.userId,x.elapsedMs]),[['2',-1000],['2',-999],['1',-10],['3',-5],['1',-1]]);
 assert.deepEqual(r.ranking.map(x=>[x.userId,x.elapsedMs,x.rank]),[['1',0,1],['6',1,2]]);
 assert.equal(r.participants,2);assert.equal(r.validPosts,2);assert.equal(displayRows(r,c).length,2);
 assert.equal(rankLive(day,[first,valid],t,t+c.endMs,{...c,leadMs:0}).flyingPosts.length,0);
 assert.equal(rankLive(day,[row(-2000,1)],t,t+c.endMs,{...c,leadMs:-2000}).flyingPosts.length,1);
});

test('flying window follows the query for fractional targets and custom lead offsets',()=>{
 const conf={...c,leadMs:-1010},target=t+500;
 assert.match(liveQuery(target,conf),new RegExp(`since_time:${(t-1000)/1000}`));
 const r=rankLive(day,[row(-1001,1),row(-1000,2),row(499,3),row(500,4)],target,target+c.endMs,conf);
 assert.deepEqual(r.flyingPosts.map(x=>x.elapsedMs),[-1500,-1]);
 assert.deepEqual(r.ranking.map(x=>x.elapsedMs),[0]);
});
