import {snowflake} from './collector.mjs';
export function rankLive(day,rows,target,cutoff,c){
 const posts=new Map();for(const r of rows){if(r.text!==c.keyword||r.retweet||!/^\d+$/.test(r.userId??''))continue;let t;try{t=snowflake(r.id)}catch{continue}if(t<target+c.leadMs||t>cutoff||posts.has(r.id))continue;
 const elapsedMs=t-target;posts.set(r.id,{...r,username:/^[A-Za-z0-9_]{1,15}$/.test(r.username??'')?r.username:null,elapsedMs,distanceMs:Math.abs(elapsedMs),timeJst:new Date(t+32400000).toISOString().slice(11,23)});}
 const sorted=[...posts.values()].sort((a,b)=>a.distanceMs-b.distanceMs||a.elapsedMs-b.elapsedMs||(BigInt(a.id)<BigInt(b.id)?-1:1));const seen=new Set(),ranking=[];
 for(const r of sorted){if(seen.has(r.userId))continue;seen.add(r.userId);const previous=ranking.at(-1);ranking.push({...r,rank:previous?.distanceMs===r.distanceMs?previous.rank:ranking.length+1});}
 return {day,target:new Date(target).toISOString(),cutoff:new Date(cutoff).toISOString(),participants:ranking.length,validPosts:posts.size,ranking};
}
export function displayRows(report,c){return report.ranking.filter(r=>r.rank<=c.top||r.elapsedMs===c.specialMs||r.rank===c.specialRank)}
export function csvFor(report){const cell=v=>'"'+String(v??'').replace(/"/g,'""')+'"';return ['rank,user_id,username,post_id,time_jst,elapsed_ms,distance_ms',...report.ranking.map(r=>[r.rank,r.userId,r.username,r.id,r.timeJst,r.elapsedMs,r.distanceMs].map(cell).join(','))].join('\n')+'\n';}
