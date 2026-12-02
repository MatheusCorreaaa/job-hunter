'use strict';

const {writeFileSync}=require('node:fs');
const {join}=require('node:path');
const {readConfig}=require('../account.cjs');

const output=join(__dirname,'..','release-config.json');
const account=readConfig(output);
if (!account) throw new Error('Configure JOB_HUNTER_SUPABASE_URL e JOB_HUNTER_SUPABASE_KEY com a URL e a chave pública publishable.');
writeFileSync(output,JSON.stringify(account)+'\n',{mode:0o600});

async function verifyProvider() {
  const headers={apikey:account.key};
  const options={headers,signal:AbortSignal.timeout(15000)};
  const settings=await fetch(account.url+'/auth/v1/settings',options);
  const providers=await settings.json();
  if (!settings.ok || !providers.external?.email || !providers.external?.google || providers.disable_signup) {
    throw new Error('Ative o cadastro por e-mail e o provedor Google no Supabase antes de publicar.');
  }
  const table=await fetch(account.url+'/rest/v1/job_hunter_state?select=revision&limit=0',options);
  const response=await table.json();
  if (table.ok || response.code!=='42501') throw new Error('Aplique a migração de sincronização e verifique a proteção da tabela antes de publicar.');
}

if (process.argv.includes('--verify-provider')) {
  verifyProvider().catch((error)=>{console.error(error.message);process.exitCode=1;});
}
