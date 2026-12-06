import {randomUUID} from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {csvFor,compactReport} from './live-ranking.mjs';
import {claim} from './delivery.mjs';
import {publicationDateAllowed} from './run-mode.mjs';

export function winnerPostUrl(winner) {
  const id = winner?.id;
  if (typeof id !== 'string' || !/^\d+$/.test(id)) throw Error('Invalid winner post ID');
  const username = winner.username;
  const account = typeof username === 'string' && /^[A-Za-z0-9_]{1,15}$/.test(username) ? username : 'i/web';
  return `https://x.com/${account}/status/${id}`;
}

export function reportPath(c, day) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw Error('Invalid report date');
  return path.join(c.output, day);
}
export async function atomicWrite(file,data){const tmp=file+'.'+randomUUID()+'.tmp';try{await fs.writeFile(tmp,data,{mode:0o600});await fs.rename(tmp,file);}finally{await fs.rm(tmp,{force:true}).catch(()=>{});}}
export async function saveReport(c, report) {
  const base = reportPath(c, report.day);
  await fs.mkdir(c.output, {recursive:true});
  await atomicWrite(base+'.json', JSON.stringify(compactReport(report),null,2)+'\n');
  const csv = csvFor(report);
  await atomicWrite(base+'.csv', csv);
  return csv;
}
export async function publishOnce(c, report, kind, fn, claimFn=claim) {
  try {
    if (!await claimFn({...c,mode:report.mode??'live',claimScope:report.claimScope},report.day,kind,report.runId)) {
      report.publication[kind] = 'already-claimed';
      await saveReport(c,report);
      return false; // A reservation alone does not prove the previous post succeeded.
    }
    report.publication[kind] = 'reserved';
    await saveReport(c,report);
    const id = await fn();
    report.publication[kind] = {state:'posted',id};
    await saveReport(c,report);
    return true;
  } catch(e) {
    report.publication[kind] = {state:'review_required',reason:e.message,...(e.status?{httpStatus:e.status}:{}),...(e.bufferId?{bufferId:e.bufferId}:{})};
    console.error(`${kind} publication stopped: ${e.message}`);
    await saveReport(c,report);
    return false;
  }
}
export function canPublishTop(c, report, today) {
  return c.publish && publicationDateAllowed(c,report,today) && report.paginationExhausted===true &&
    report.ranking.length>0 && ![401,403,429].includes(report.publication?.winner?.httpStatus) && (report.publication?.top===undefined||report.publication.top==='disabled');
}
