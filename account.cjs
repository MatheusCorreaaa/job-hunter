'use strict';

const {createServer}=require('node:http');
const {once}=require('node:events');
const {randomBytes}=require('node:crypto');
const {readFileSync,writeFileSync,renameSync,unlinkSync}=require('node:fs');

const CALLBACK_PATH='/job-hunter/auth/callback';

function readConfig(filename,env=process.env) {
  let bundled={};
  try { bundled=JSON.parse(readFileSync(filename,'utf8')); } catch {}
  const url=String(env.JOB_HUNTER_SUPABASE_URL || bundled?.url || '').trim();
  const key=String(env.JOB_HUNTER_SUPABASE_KEY || bundled?.key || '').trim();
  try {
    const project=new URL(url);
    if (project.protocol==='https:' && !project.username && !project.password && project.pathname==='/' &&
        !project.search && !project.hash && /^sb_publishable_[\w-]+$/.test(key)) {
      return {url:project.origin,key};
    }
  } catch {}
  return null;
}

function encryptedStorage(filename,safeStorage) {
  let values={};
  const secure=safeStorage.isEncryptionAvailable() && safeStorage.getSelectedStorageBackend?.()!=='basic_text';
  if (secure) {
    try {
      values=JSON.parse(safeStorage.decryptString(readFileSync(filename)));
    } catch {}
  }
  function save() {
    if (!secure) return;
    if (!Object.keys(values).length) {
      try { unlinkSync(filename); } catch (error) { if (error.code!=='ENOENT') throw error; }
      return;
    }
    writeFileSync(filename+'.tmp',safeStorage.encryptString(JSON.stringify(values)),{mode:0o600});
    renameSync(filename+'.tmp',filename);
  }
  return {
    getItem:(key)=>values[key] ?? null,
    setItem:(key,value)=>{values[key]=value;save();},
    removeItem:(key)=>{delete values[key];save();},
    clear:()=>{values={};save();}
  };
}

function checkedEmail(input) {
  const email=typeof input==='string'?input.trim().toLowerCase():'';
  if (email.length>254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error('Informe um e-mail válido.');
  }
  return email;
}

function emailError(error) {
  if (error.status===429) return 'Aguarde um pouco antes de pedir outro código.';
  if (error.code==='otp_expired') return 'O código expirou ou está incorreto. Tente de novo ou peça outro.';
  return 'O serviço de login não respondeu como esperado. Tente novamente.';
}

async function googleLogin(auth,openExternal) {
  const nonce=randomBytes(24).toString('base64url');
  let settle;
  const callback=new Promise((resolve)=>{settle=resolve;});
  const server=createServer((request,response)=>{
    const address=new URL(request.url,'http://127.0.0.1');
    if (request.method!=='GET' || address.pathname!==CALLBACK_PATH+'/'+nonce) {
      response.writeHead(404).end();
      return;
    }
    const code=address.searchParams.get('code');
    response.writeHead(200,{'content-type':'text/plain; charset=utf-8','cache-control':'no-store'});
    response.end(code?'Autorização recebida. Você pode voltar ao Job Hunter.':'Não foi possível concluir o login. Volte ao Job Hunter.');
    settle(code);
  });
  server.requestTimeout=10000;
  let timeout;
  try {
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    const redirectTo='http://127.0.0.1:'+server.address().port+CALLBACK_PATH+'/'+nonce;
    const {data,error}=await auth.signInWithOAuth({provider:'google',options:{redirectTo,skipBrowserRedirect:true}});
    if (error || !data?.url) throw new Error('Não foi possível iniciar o login pelo Google.');
    timeout=setTimeout(()=>settle(null),120000);
    await openExternal(data.url);
    const code=await callback;
    if (!code) throw new Error('A autorização do Google não foi concluída. Tente novamente.');
    const result=await auth.exchangeCodeForSession(code);
    if (result.error || !result.data.session) throw new Error('Não foi possível confirmar o login pelo Google.');
    return result.data.session.user;
  } finally {
    clearTimeout(timeout);
    server.close();
    server.closeIdleConnections();
  }
}

function createAccountService(config,storage,openExternal) {
  const {createClient}=require('@supabase/supabase-js');
  const client=createClient(config.url,config.key,{auth:{
    storage,flowType:'pkce',detectSessionInUrl:false,persistSession:true,autoRefreshToken:false
  },global:{fetch:(input,options={})=>{
    const timeout=AbortSignal.timeout(15000);
    const signal=options.signal?AbortSignal.any([options.signal,timeout]):timeout;
    return fetch(input,{...options,signal});
  }}});
  return {
    async restore() {
      const {data,error}=await client.auth.getSession();
      if (error) return null;
      return data.session?.user ?? null;
    },
    async sendCode(input) {
      const email=checkedEmail(input);
      const {error}=await client.auth.signInWithOtp({email,options:{shouldCreateUser:true}});
      if (error) throw new Error(emailError(error));
      return email;
    },
    async verify(input,token) {
      const email=checkedEmail(input);
      if (typeof token!=='string' || !/^\d{6,10}$/.test(token.trim())) throw new Error('Digite o código recebido por e-mail.');
      const {data,error}=await client.auth.verifyOtp({type:'email',email,token:token.trim()});
      if (error) throw new Error(emailError(error));
      if (!data.session) throw new Error('O login não foi confirmado. Peça outro código.');
      return data.session.user;
    },
    google:()=>googleLogin(client.auth,openExternal),
    async signOut() {
      try { await client.auth.signOut({scope:'local'}); }
      finally { storage.clear(); }
    },
    async readState(id) {
      const {data,error}=await client.from('job_hunter_state').select('revision,payload').eq('user_id',id).maybeSingle();
      if (error) throw error;
      return data;
    },
    async searchJooble(queries,signal) {
      const {data,error,response}=await client.functions.invoke('jooble-search',{body:{queries},signal});
      if (error) {
        const issue=response?.status===401?'jooble-sign-in':response?.status===429?'http-429':'jooble-service';
        return queries.map(()=>({issue}));
      }
      return data?.results;
    },
    async readMuseJobs(id,since) {
      const {data,error}=await client.from('muse_jobs')
        .select('source_url,apply_url,title,company,type,mode,location,city,state,published_at,valid_through,required,preferred,description')
        .eq('user_id',id).gte('published_at',since)
        .order('published_at',{ascending:false}).order('source_url').limit(200);
      if (error) throw error;
      return data ?? [];
    },
    async writeState(id,previous,payload) {
      const store=client.from('job_hunter_state');
      const result=previous
        ? await store.update({revision:previous.revision+1,payload}).eq('user_id',id).eq('revision',previous.revision).select('revision').maybeSingle()
        : await store.insert({user_id:id,payload}).select('revision').single();
      if (result.error?.code==='23505') return false;
      if (result.error) throw result.error;
      return !!result.data;
    }
  };
}

module.exports={readConfig,encryptedStorage,checkedEmail,googleLogin,createAccountService};
