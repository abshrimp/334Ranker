export const EPOCH = 1288834974657n;
export function windowFor(day) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw Error('Invalid day');
  const start = Date.parse(day+'T03:34:00+09:00');
  if (!Number.isFinite(start) || new Date(start+9*3600000).toISOString().slice(0,10)!==day) throw Error('Invalid day');
  return {start,end:start+60000};
}
export const jstDay = (now=Date.now()) => new Date(now+9*3600000).toISOString().slice(0,10);
export function snowflake(id) {
  if (typeof id!=='string'||!/^\d{1,20}$/.test(id)) throw Error('Invalid snowflake');
  return Number((BigInt(id)>>22n)+EPOCH);
}
// Read only top-level timeline items, not quoted or nested tweets.
export function graphqlRows(body) {
  const instructions=body?.data?.search_by_raw_query?.search_timeline?.timeline?.instructions;
  if(!Array.isArray(instructions)||body.errors?.length) throw Error('Missing or partial SearchTimeline instructions');
  const rows=[];
  function item(x) {
    const c=x?.itemContent??x?.content??x;
    let t=c?.tweet_results?.result;
    if(t?.__typename==='TweetWithVisibilityResults') t=t.tweet;
    if(!t?.legacy && !t?.details) return;
    const u=t.core?.user_results?.result??t.core?.user_result?.result??t.author_results?.result;
    rows.push({id:t.rest_id??t.legacy?.id_str,userId:t.legacy?.user_id_str??u?.rest_id,username:u?.core?.screen_name??u?.legacy?.screen_name??null,text:t.note_tweet?.note_tweet_results?.result?.text??t.details?.full_text??t.legacy?.full_text,retweet:!!(t.legacy?.retweeted_status_result||t.retweeted_status_result||t.retweeted_status_results||t.repost_results||t.legacy?.retweeted_status_id_str),displayName:u?.core?.name??u?.legacy?.name??null,avatar:u?.avatar?.image_url??u?.legacy?.profile_image_url_https??null,source:t.source??t.legacy?.source??t.details?.source??null});
  }
  for(const ins of instructions) {
    if(ins.type==='TimelineAddEntries') for(const e of ins.entries??[]) {
      if(Array.isArray(e.content?.items)) for(const m of e.content.items) item(m.item);
      else item(e.content);
    }
    if(ins.type==='TimelineAddToModule') for(const m of ins.moduleItems??[]) item(m.item);
  }
  return rows;
}
// Select the latest eligible post per stable user ID before ranking.
export function latestPerUser(posts) {
  const byUser=new Map();
  for(const row of posts){
    const prev=byUser.get(row.userId);
    if(!prev||row.elapsedMs>prev.elapsedMs||(row.elapsedMs===prev.elapsedMs&&BigInt(row.id)>BigInt(prev.id)))byUser.set(row.userId,row);
  }
  return [...byUser.values()];
}
