// Keep authentication scoped to one explicitly configured account per role.
export function credentialsFor(role,env=process.env){
 if(role!=='search'&&role!=='post')throw Error('Invalid authentication role');
 const prefix=role==='search'?'X_SEARCH':'X_POST';
 let authToken=env[prefix+'_AUTH_TOKEN'],csrfToken=env[prefix+'_CSRF_TOKEN'];
 // Legacy credentials are search-only; never use them for publication.
 if(role==='search'&&!authToken&&!csrfToken){authToken=env.X_AUTH_TOKEN;csrfToken=env.X_CSRF_TOKEN;}
 if(!env.X_WEB_BEARER||!authToken||!csrfToken)throw Error('Missing '+role+' credentials (X_WEB_BEARER and '+prefix+'_AUTH_TOKEN / '+prefix+'_CSRF_TOKEN)');
 return {bearer:env.X_WEB_BEARER,authToken,csrfToken};
}
export function authHeaders({bearer,authToken,csrfToken}={}){
 if(!bearer||!authToken||!csrfToken)throw Error('Missing authorized credentials');
 if(!/^[\w.%~-]+$/.test(authToken)||!/^[-\w.%~]+$/.test(csrfToken)||/[\r\n]/.test(bearer))throw Error('Invalid credentials format');
 return {Authorization:`Bearer ${bearer}`,Cookie:`auth_token=${authToken}; ct0=${csrfToken}`,'x-csrf-token':csrfToken,Accept:'application/json'};
}
