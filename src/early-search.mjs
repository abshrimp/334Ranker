// Early collection is a first-page snapshot, never a final publication checkpoint.
export function earlySearchAt(c,{target,scheduled,replay},now=Date.now()){
 const wait=c.earlySearchWaitMs??0;
 if(!wait||replay||wait>=scheduled-target||now>target+wait)return null;
 return target+wait;
}
export function mergeSearchRows(early,final){
 const rows=new Map();
 for(const row of early)rows.set(row.id,{...row,earlyOnly:true});
 for(const row of final)rows.set(row.id,{...row,earlyOnly:false});
 return [...rows.values()];
}
export function validEarlySnapshot(result){
 return result.pages>0&&(result.exhausted===true||result.reason==='scroll-cap-or-unconfirmed-end');
}
