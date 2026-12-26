import {snowflake,latestPerUser} from './collector.mjs';
import {searchStartSeconds} from './settings.mjs';
import {RECOVERY_USER_LIMIT} from './official-search.mjs';
export function rankLive(day,rows,target,cutoff,c){
 const searchStart=searchStartSeconds(target)*1000;
 const posts=new Map(),flying=new Map();for(const r of rows){if(r.text!==c.keyword||r.retweet||!/^\d+$/.test(r.userId??''))continue;let t;try{t=snowflake(r.id)}catch{continue}
 if(t<searchStart||t>cutoff)continue;
 const bucket=t<target?flying:posts;
 if(bucket.has(r.id))continue;
 const elapsedMs=t-target;bucket.set(r.id,{...r,username:/^[A-Za-z0-9_]{1,15}$/.test(r.username??'')?r.username:null,elapsedMs});}
 const sorted=latestPerUser(posts.values()).sort((a,b)=>a.elapsedMs-b.elapsedMs||(BigInt(a.id)<BigInt(b.id)?-1:1));const ranking=[];
 for(const r of sorted){const previous=ranking.at(-1);ranking.push({...r,rank:previous?.elapsedMs===r.elapsedMs?previous.rank:ranking.length+1});}
 return {day,target:new Date(target).toISOString(),cutoff:new Date(cutoff).toISOString(),participants:ranking.length,validPosts:posts.size,ranking,flyingPosts:[...flying.values()].sort((a,b)=>a.elapsedMs-b.elapsedMs||(BigInt(a.id)<BigInt(b.id)?-1:1))};
}
export function displayRows(report,c){return report.ranking.filter(r=>r.rank<=c.top||r.elapsedMs===c.specialMs||r.rank===c.specialRank)}
// Older snapshots may contain redundant timing fields; omit them when saving again.
export function compactReport(report){
 if(!Array.isArray(report.ranking))return report;
 const compact=({distanceMs,timeJst,...row})=>row;
 return {...report,ranking:report.ranking.map(compact),...(Array.isArray(report.flyingPosts)?{flyingPosts:report.flyingPosts.map(compact)}:{})};
}
export function csvFor(report){const cell=v=>'"'+String(v??'').replace(/"/g,'""')+'"';return ['rank,user_id,username,post_id,elapsed_ms',...report.ranking.map(r=>[r.rank,r.userId,r.username,r.id,r.elapsedMs].map(cell).join(','))].join('\n')+'\n';}

// A successfully completed early-to-late participant-limited recovery is publishable,
// even though its full-minute pagination is not exhausted. Genuine failures are not.
export function rankingReady(report){
 if(report.paginationExhausted===true)return true;
 const recovery=report.metadata?.officialFallback;
 return report.rankingStatus==='final'&&report.rankingCoverage==='participant-limit'&&Array.isArray(report.ranking)&&report.ranking.length>=RECOVERY_USER_LIMIT&&report.stopReason==='participant-limit-reached'&&
  recovery?.state==='limited'&&recovery.limitReached===true&&recovery.order==='oldest-first'&&
  Number.isSafeInteger(recovery.completedSeconds)&&recovery.completedSeconds>0&&
  Number.isSafeInteger(recovery.participants)&&recovery.participants>=RECOVERY_USER_LIMIT;
}

export function reuseFirstSecond(report,official){
 if(official?.state!=='completed'||official.boundary!==999||!(official.pages>0))return null;
 const participants=report.ranking.filter(r=>r.elapsedMs>=0&&r.elapsedMs<1000).length;
 if(participants<RECOVERY_USER_LIMIT)return null;
 return {state:'limited',limitReached:true,reason:'participant-limit-reached',order:'oldest-first',
  completedSeconds:1,participants,pages:0,requests:0,reusedSupplement:true};
}
