// Public lookup is advisory: only a structured not-found response suppresses a quote.
export async function checkPublicPost(postId,{fetcher=fetch,timeoutMs=5000}={}){
 if(typeof postId!=='string'||!/^\d{1,20}$/.test(postId))return 'unknown';
 try{
  const response=await fetcher(new URL('https://api.fxtwitter.com/2/status/'+postId),{
   headers:{Accept:'application/json','User-Agent':'334Ranker (+https://github.com/abshrimp/334Ranker)'},
   redirect:'error',signal:AbortSignal.timeout(timeoutMs)
  });
  if(!response.ok&&response.status!==404&&response.status!==410)return 'unknown';
  const body=await response.json();
  if([404,410].includes(body?.code)&&[200,body.code].includes(response.status)&&(!body.status||body.status.type==='tombstone'))return 'unavailable';
  if(response.ok&&body?.code===200&&body.status?.id===postId)return 'available';
  return 'unknown';
 }catch{return 'unknown';}
}
