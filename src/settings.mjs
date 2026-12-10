import {DEFAULT_TIMEZONE,validateTimezone,localTimestamp} from './timezone.mjs';
export function settings(env=process.env){
 const int=(k,d,min,max)=>{const x=env[k]==null||env[k]===''?d:Number(env[k]);if(!Number.isSafeInteger(x)||x<min||x>max)throw Error(`Invalid ${k}`);return x};
 const bool=k=>env[k]==='true';
 const clock=env.TARGET_TIME||'03:34:00.000';
 const timezone=validateTimezone(env.TARGET_TIMEZONE||DEFAULT_TIMEZONE);
 if(!/^([01]\d|2[0-3]):[0-5]\d:[0-5]\d\.\d{3}$/.test(clock))throw Error('Invalid TARGET_TIME');
 return {officialSearch:bool('X_OFFICIAL_SEARCH_ENABLED'),clockMaxErrorMs:int('CLOCK_MAX_ERROR_MS',500,50,10000),readAttempts:int('READ_ATTEMPTS',3,1,5),mediaAttempts:int('MEDIA_ATTEMPTS',3,1,5),renderAttempts:int('RENDER_ATTEMPTS',3,1,5),deliveryAttempts:int('DELIVERY_ATTEMPTS',4,1,6),retryBaseMs:int('RETRY_BASE_MS',1000,0,10000),retryMaxDelayMs:int('RETRY_MAX_DELAY_MS',10000,100,60000),renderTimeoutMs:int('RENDER_TIMEOUT_MS',120000,1000,300000),observationBeforeSeconds:int('OBSERVATION_BEFORE_SECONDS',120,0,86400),observationText:env.OBSERVATION_TEXT??'334観測中 ({date})',clock,timezone,keyword:env.KEYWORD||'334',waitMs:int('SEARCH_WAIT_MS',61000,0,86400000),earlySearchWaitMs:int('EARLY_SEARCH_WAIT_MS',3000,0,86400000),endMs:int('SEARCH_END_OFFSET_MS',59999,0,86399999),top:int('TOP_N',30,1,1000),specialMs:int('SPECIAL_RESULT_MS',334,-86400000,86400000),specialRank:int('SPECIAL_RANK',334,1,100000),nearMs:int('NEAR_RESULT_MS',10,0,86400000),prepareBeforeSeconds:int('X_SEARCH_PREPARE_BEFORE_SECONDS',120,0,3600),maxScroll:int('X_SEARCH_MAX_SCROLL',30,0,200),scrollWaitMs:int('X_SEARCH_SCROLL_WAIT_MS',2500,100,60000),timeoutMs:int('HTTP_TIMEOUT_MS',20000,100,120000),scale:int('IMAGE_SCALE',3,1,4),avatarTimeoutMs:int('AVATAR_TIMEOUT_MS',5000,100,30000),publish:bool('PUBLISH_ENABLED'),testPublish:bool('TEST_PUBLISH_ENABLED'),testPrefix:env.TEST_POST_PREFIX??'[TEST] ',receiver:env.RESULT_SERVER_URL||'',token:env.RESULT_SERVER_TOKEN||'',output:env.RESULT_DIR||'results',winnerText:env.WINNER_TEXT||"Today's winner",topText:env.TOP_TEXT||"Today's top {top}",bufferKey:env.BUFFER_API_KEY||'',bufferOrg:env.BUFFER_ORGANIZATION_ID||'',bufferChannel:env.BUFFER_CHANNEL_ID||''};
}
export function targetFor(day,c){return localTimestamp(day,c.clock,c.timezone);}
// Include the entire second immediately before the target's second.
export function searchStartSeconds(target){return Math.floor(target/1000)-1;}
export function liveQuery(target,c){return `${JSON.stringify(c.keyword)} since_time:${searchStartSeconds(target)} -filter:retweets until_time:${Math.ceil((target+c.endMs+1)/1000)}`;}
export async function waitUntil(t,{now=Date.now,sleep=ms=>new Promise(r=>setTimeout(r,ms))}={}){while(now()<t)await sleep(Math.min(t-now(),1000));}
