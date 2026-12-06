import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
const exec=promisify(execFile);
const script=fileURLToPath(new URL('../scripts/discover_metadata.py',import.meta.url));
export async function browserPage(options={},run=exec){
 const timeout=options.metadataTimeoutMs??20000;
 // Do not pass X credentials or receiver secrets into the browser subprocess.
 const env=Object.fromEntries(['PATH','HOME','TMPDIR','TMP','TEMP','LANG','LC_ALL','SYSTEMROOT','USERPROFILE','XDG_RUNTIME_DIR','DISPLAY'].filter(k=>process.env[k]!==undefined).map(k=>[k,process.env[k]]));
 let stdout;
 try{
  ({stdout}=await run(process.env.PYTHON_PATH||'python3',[script,'--chromium',options.chromium||'chromium','--timeout-ms',String(timeout)],{env,timeout:2*timeout+15000,maxBuffer:21000000}));
 }catch(e){
  const reason=e?.killed?'timeout':e?.code==='ENOENT'?'python-not-found':e?.code==='ERR_CHILD_PROCESS_STDIO_MAXBUFFER'?'output-too-large':typeof e?.code==='number'?'exit-'+e.code:'process-error';
  throw Error('Public metadata subprocess failed ('+reason+'); stopped');
 }
 let snapshot;try{snapshot=JSON.parse(stdout);}catch{throw Error('Invalid public metadata browser output');}
 if(typeof snapshot?.error==='string')throw Error(snapshot.error);
 return snapshot;
}
