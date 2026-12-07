import fs from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {jstDay} from './src/collector.mjs';
import {atomicWrite} from './src/report.mjs';
import {notifyError} from './src/error-notification.mjs';

const env=process.env,mode=env.RUN_MODE==='test'?'test':'live',today=jstDay();
const daysAgo=Number(env.TEST_DAYS_AGO||'1');
const fallbackDay=env.TARGET_DAY||(mode==='test'&&Number.isSafeInteger(daysAgo)&&daysAgo>=0&&daysAgo<=3650?jstDay(Date.now()-daysAgo*86400000):today);
const runId=env.GITHUB_RUN_ID?`${env.GITHUB_RUN_ID}-${env.GITHUB_RUN_ATTEMPT||'1'}`:randomUUID();
const claimScope=env.GITHUB_RUN_ID?`github-${env.GITHUB_RUN_ID}`:`local-${runId}`;
const testPublish=env.TEST_PUBLISH_ENABLED==='true';
const c={mode,testPublish,publish:mode==='test'?testPublish:env.PUBLISH_ENABLED==='true',testPrefix:env.TEST_POST_PREFIX??'[TEST] ',errorText:env.ERROR_TEXT??'本日の334集計結果を正常に投稿できませんでした。',receiver:env.RESULT_SERVER_URL||'',token:env.RESULT_SERVER_TOKEN||'',bufferKey:env.BUFFER_API_KEY||'',bufferOrg:env.BUFFER_ORGANIZATION_ID||'',bufferChannel:env.BUFFER_CHANNEL_ID||'',timeoutMs:20000};
let report={day:fallbackDay,mode,runId,...(mode==='test'?{claimScope,testPublishRequested:testPublish}:{})};
if(env.REPORT_PATH){
 try{
  const saved=JSON.parse(await fs.readFile(env.REPORT_PATH,'utf8'));
  if(saved.mode!==mode||saved.day!==fallbackDay)throw Error('Checkpoint does not match current run');
  report={...report,...saved};
 }catch{console.error('Cannot verify saved checkpoint; using current run date');}
}
const output=env.RESULT_DIR||'results';
await fs.mkdir(output,{recursive:true});
const result=await notifyError(c,report,{today,record:state=>atomicWrite(path.join(output,'error-notification.json'),JSON.stringify({day:report.day,runId:report.runId,...state},null,2)+'\n')});
console.log('Error notification: '+result.state+(result.reason?' ('+result.reason+')':''));
// Missing daily image is a failure even when the error notice succeeds.
if(!['skipped','already-claimed'].includes(result.state))process.exitCode=1;
