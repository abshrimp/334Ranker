import fs from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {settings} from '../src/settings.mjs';
import {finalize} from '../src/finalize.mjs';
import {localDay} from '../src/timezone.mjs';
import {isolateTest,publicationDateAllowed} from '../src/run-mode.mjs';
const file=process.argv[2];if(!file)throw Error('Usage: node scripts/recover.mjs report.json');
const report=JSON.parse(await fs.readFile(file,'utf8'));const c=isolateTest(settings(),report.mode,{initial:true});
const explicit=Boolean(process.env.RECOVERY_RUN_ID);
if(report.finalizationFinishedAt&&!explicit){console.log('Finalization already attempted; no automatic replay');process.exit(0);}
if(explicit){
 // Save a separate snapshot, never overwrite original run or automatically repeat a post.
 report.recoveredFrom=report.runId;report.runId=process.env.GITHUB_RUN_ID?`${process.env.GITHUB_RUN_ID}-${process.env.GITHUB_RUN_ATTEMPT||'1'}-recovery`:randomUUID();
 delete report.finalizationFinishedAt;
 // Recover rendering/delivery only. No replay of ambiguous mutations or account restrictions.
 c.publish=false;
}else {
 // An interrupted process may already have delivered a snapshot. Keep the recovery separate.
 report.recoveredFrom=report.runId;report.runId=process.env.GITHUB_RUN_ID?`${process.env.GITHUB_RUN_ID}-${process.env.GITHUB_RUN_ATTEMPT||'1'}-interrupted`:randomUUID();
 if(!publicationDateAllowed(c,report,localDay(Date.now(),c.timezone))||report.publicationError)c.publish=false;
}
if((await finalize(report,c)).failed)process.exitCode=1;
