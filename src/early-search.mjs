import {randomInt} from 'node:crypto';

// Early collection is a paginated snapshot, never a final publication checkpoint.
export function earlySearchAt(c,{target,scheduled,replay},now=Date.now()){
 const wait=c.earlySearchWaitMs??0;
 if(!wait||replay||target+wait>=scheduled-1000||now>=scheduled-1000)return null;
 return target+wait;
}
// SSH preparation begins 5–12 seconds before the target (inclusive, in ms).
// Local search keeps its configurable preparation lead; replays start immediately.
export function browserPreparationAt(c,{target,scheduled,replay},backend,random=randomInt){
 if(replay)return null;
 return backend==='ssh'?target-random(5000,12001):scheduled-c.prepareBeforeSeconds*1000;
}
export function mergeSearchRows(early,final){
 const rows=new Map();
 for(const row of early)rows.set(row.id,{...row,earlyOnly:true});
 for(const row of final){
  const previous=rows.get(row.id);
  const merged={...row,earlyOnly:row.earlyOnly===true};
  if(previous&&previous.userId===row.userId){
   for(const key of ['username','displayName','avatar'])if(merged[key]==null&&previous[key]!=null)merged[key]=previous[key];
  }
  rows.set(row.id,merged);
 }
 return [...rows.values()];
}
