// OpenSSH transports the same NDJSON protocol; no remote shell access is needed.
export function searchBackend(env=process.env){
 const backend=env.X_SEARCH_BACKEND||'local';
 if(!['local','ssh'].includes(backend))throw Error('Invalid X_SEARCH_BACKEND');
 return backend;
}
const quote=value=>"'"+String(value).replaceAll("'","'\\''")+"'";
export function sshCollector(args,env=process.env){
 const host=env.X_SEARCH_SSH_HOST,user=env.X_SEARCH_SSH_USER;
 const key=env.X_SEARCH_SSH_KEY_PATH,knownHosts=env.X_SEARCH_SSH_KNOWN_HOSTS_PATH;
 if(!host||!(/^[A-Za-z0-9][A-Za-z0-9.:-]*$/).test(host)||!user||!(/^[A-Za-z_][A-Za-z0-9_-]*$/).test(user)||!key||!knownHosts||/[\r\n]/.test(key+knownHosts))throw Error('Missing or invalid SSH search configuration');
 const port=Number(env.X_SEARCH_SSH_PORT||22);
 if(!Number.isInteger(port)||port<1||port>65535)throw Error('Invalid X_SEARCH_SSH_PORT');
 return {command:'ssh',args:['-F','/dev/null','-T','-o','BatchMode=yes','-o','IdentitiesOnly=yes','-o','StrictHostKeyChecking=yes','-o','GlobalKnownHostsFile=/dev/null','-o','UserKnownHostsFile='+knownHosts,'-o','ConnectTimeout=15','-o','ServerAliveInterval=15','-o','ServerAliveCountMax=3','-i',key,'-p',String(port),'-l',user,'--',host,['collect-v1',...args].map(quote).join(' ')]};
}
