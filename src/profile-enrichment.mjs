const validId=id=>typeof id==='string'&&/^[1-9][0-9]{0,19}$/.test(id);
const validName=name=>typeof name==='string'&&/^[A-Za-z0-9_]{1,15}$/.test(name);
function validAvatar(value){
 try{
  const url=new URL(value);
  return url.origin==='https://pbs.twimg.com'&&['/profile_images/','/sticky/default_profile_images/'].some(p=>url.pathname.startsWith(p))&&!url.username&&!url.password;
 }catch{return false;}
}
function profileFields(row){
 return {username:validName(row.username)?row.username:null,
  displayName:typeof row.displayName==='string'&&row.displayName.trim()?row.displayName:null,
  avatar:validAvatar(row.avatar)?row.avatar:null};
}
function fill(existing,fallback){
 return Object.fromEntries(Object.keys(existing).map(k=>[k,existing[k]??fallback[k]??null]));
}
const complete=p=>!!(p.username&&p.displayName&&p.avatar);

// Documented public profile endpoint; do not pass X credentials.
export async function fetchPublicProfile(userId,{fetcher=fetch,timeoutMs=5000}={}){
 if(!validId(userId))return null;
 try{
  const response=await fetcher(new URL('https://api.fxtwitter.com/2/profile/id:'+userId),{
   headers:{Accept:'application/json','User-Agent':'334Ranker (+https://github.com/abshrimp/334Ranker)'},
   redirect:'error',signal:AbortSignal.timeout(timeoutMs)
  });
  if(!response.ok)return null;
  const body=await response.json();
  if(body?.code!==200||body.user?.id!==userId||body.user.protected===true)return null;
  return profileFields({username:body.user.screen_name,displayName:body.user.name,avatar:body.user.avatar_url});
 }catch{return null;}
}

// Only official-source participants need enrichment. Reuse VM fields by stable user ID,
// deduplicate profile requests, and leave rank/time/early-only status unchanged.
export async function enrichOfficialProfiles(rows,c,{lookup=fetchPublicProfile,log=()=>{}}={}){
 const profiles=new Map(),targets=new Set();
 for(const row of rows){
  if(!validId(row.userId))continue;
  const fields=profileFields(row);
  if(row.source==='official')targets.add(row.userId);
  else profiles.set(row.userId,fill(fields,profiles.get(row.userId)??{}));
 }
 const existing=new Map();
 for(const row of rows){
  if(!targets.has(row.userId))continue;
  const fields=fill(profiles.get(row.userId)??profileFields({}),profileFields(row));
  existing.set(row.userId,fill(existing.get(row.userId)??profileFields({}),fields));
 }
 const summary={users:targets.size,reused:0,requested:0,completed:0,incomplete:0};
 const pending=[];
 for(const id of targets){
  if(complete(existing.get(id)))summary.reused++;
  else pending.push(id);
 }
 log(`Users: ${targets.size} | reused: ${summary.reused} | public lookups: ${pending.length}`);
 // Bounded concurrency; no automatic retries or paid user expansion.
 for(let i=0;i<pending.length;i+=3){
  await Promise.all(pending.slice(i,i+3).map(async id=>{
   summary.requested++;
   let remote=null;
   try{remote=await lookup(id,{timeoutMs:c.avatarTimeoutMs??5000});}catch{}
   const fields=fill(existing.get(id),profileFields(remote??{}));
   existing.set(id,fields);
  }));
  log(`Lookups finished: ${summary.requested}/${pending.length}`);
 }
 for(const id of targets){
  if(complete(existing.get(id)))summary.completed++;
  else summary.incomplete++;
 }
 log(`Completed: ${summary.completed}/${summary.users} | incomplete: ${summary.incomplete}`);
 return {rows:rows.map(row=>row.source==='official'&&existing.has(row.userId)?{...row,...fill(profileFields(row),existing.get(row.userId))}:row),summary};
}
