import fs from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {graphqlRows,v2Rows} from './src/collector.mjs';
import {settings,targetFor} from './src/settings.mjs';
import {rankLive} from './src/live-ranking.mjs';
import {saveReport} from './src/report.mjs';
import {render} from './src/render.mjs';
const [day,...files]=process.argv.slice(2);
if(!day||!files.length){console.error('Usage: node import.mjs YYYY-MM-DD input.json [input.har ...]');process.exit(1)}
const rows=[];let responses=0;
function parse(b){if(b?.data?.search_by_raw_query){rows.push(...graphqlRows(b));responses++}else{rows.push(...v2Rows(b));responses++}}
for(const path of files){
 const input=JSON.parse(await fs.readFile(path,'utf8'));
 if(input.log?.entries){
  for(const entry of input.log.entries){let u;try{u=new URL(entry.request.url)}catch{continue}
   if(u.hostname!=='x.com'||!u.pathname.endsWith('/SearchTimeline')||entry.response.status!==200)continue;
   const c=entry.response.content;if(!c?.text)continue;
   parse(JSON.parse(c.encoding==='base64'?Buffer.from(c.text,'base64').toString('utf8'):c.text));
  }
 }else if(Array.isArray(input)){for(const b of input)parse(b)}else parse(input);
}
if(!responses){console.error('No search response bodies found. Export HAR with content or save response JSON.');process.exit(2)}
const c=settings(),target=targetFor(day,c);
const report={...rankLive(day,rows,target,target+c.waitMs,c),source:'offline-import',paginationExhausted:false,runId:randomUUID(),publication:{winner:'disabled',top:'disabled'}};
await saveReport(c,report);
console.log(`${report.participants} participants / ${report.validPosts} posts from ${responses} responses (completeness unverified)`);
if(process.env.IMPORT_RENDER==='true')await render(report,c);
