export const EPOCH = 1288834974657n;
export function snowflake(id) {
  if (typeof id!=='string'||!/^\d{1,20}$/.test(id)) throw Error('Invalid snowflake');
  return Number((BigInt(id)>>22n)+EPOCH);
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
