import {credentialsFor,authHeaders} from './auth.mjs';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
const exec=promisify(execFile);
const script=fileURLToPath(new URL('../scripts/discover_metadata.py',import.meta.url));
export async function browserPage(options={},run=exec){
 const timeout=options.metadataTimeoutMs??20000;
 // Use only the explicitly configured search account. Never inherit post or receiver secrets.
 const env=Object.fromEntries(['PATH','HOME','TMPDIR','TMP','TEMP','LANG','LC_ALL','SYSTEMROOT','USERPROFILE','XDG_RUNTIME_DIR','DISPLAY'].filter(k=>process.env[k]!==undefined).map(k=>[k,process.env[k]]));
 const credentials=credentialsFor('search',options.authEnv??process.env);
 authHeaders(credentials); // validate cookie values before use
 let stdout;
 try{
  ({stdout}=await run(process.env.PYTHON_PATH||'python3',[script,'--chromium',options.chromium||'chromium','--timeout-ms',String(timeout)],{env:{...env,X_METADATA_AUTH_TOKEN:credentials.authToken,X_METADATA_CSRF_TOKEN:credentials.csrfToken},timeout:2*timeout+15000,maxBuffer:21000000}));
 }catch(e){
  const reason=e?.killed?'timeout':e?.code==='ENOENT'?'python-not-found':e?.code==='ERR_CHILD_PROCESS_STDIO_MAXBUFFER'?'output-too-large':typeof e?.code==='number'?'exit-'+e.code:'process-error';
  throw Error('Authenticated metadata subprocess failed ('+reason+'); stopped');
 }
 let snapshot;try{snapshot=JSON.parse(stdout);}catch{throw Error('Invalid public metadata browser output');}
 if(typeof snapshot?.error==='string')throw Error(snapshot.error);
 return snapshot;
}
