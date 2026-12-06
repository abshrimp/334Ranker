// Bounded retries for idempotent work only. Never use for post creation or claims.
export const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
export function transient(error){return error?.status!==undefined?[500,502,503,504].includes(error.status):error instanceof TypeError||['AbortError','TimeoutError'].includes(error?.name);}
export async function retry(fn,{attempts=3,baseMs=1000,maxDelayMs=10000,shouldRetry=transient,wait=sleep,onRetry=()=>{}}={}){
 for(let i=1;;i++)try{return await fn(i)}catch(e){if(i>=attempts||!shouldRetry(e))throw e;const hint=e.retryAfter;const ms=Math.max(Math.min(maxDelayMs,baseMs*2**(i-1)),hint??0);if(ms>maxDelayMs)throw e;onRetry(i,ms);await wait(ms);}
}
export function retryAfterMs(value,now=Date.now()){if(!value)return 0;const n=Number(value);return Number.isFinite(n)?Math.max(0,n*1000):Math.max(0,Date.parse(value)-now)||0;}
