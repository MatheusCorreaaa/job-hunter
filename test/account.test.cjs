'use strict';

const assert=require('node:assert/strict');
const {test}=require('node:test');
const {mkdtempSync,existsSync,rmSync}=require('node:fs');
const {tmpdir}=require('node:os');
const path=require('node:path');
const {checkedEmail,encryptedStorage,googleLogin,readConfig}=require('../account.cjs');
const {snapshot,reconcile,importHistory}=require('../account-sync.cjs');
const {changelog}=require('../updates.cjs');

const jobId='a'.repeat(24);
const manualId='11111111-1111-1111-1111-111111111111';

function workspace() {
  return {
    demo:true,saved:[],applications:{},manualApplications:[],jobs:[],encryptedKey:'chave local',resumePath:'/local/CV.pdf',
    profile:{name:'Pessoa exemplo',course:'',skills:[],resumeName:'CV.pdf'},
    settings:{modes:['Remoto'],theme:'dark'}
  };
}

test('limita a sincronização ao perfil, às preferências e ao histórico da conta',()=>{
  const data=workspace();
  data.demo=false;
  data.saved=[jobId,'demo-0'];
  data.jobs=[{id:jobId,skills:['SQL']}];
  data.applications[jobId]={status:'interview',notes:'Entrevista marcada'};
  data.manualApplications=[{id:manualId,company:'Empresa exemplo',title:'Analista'}];
  const copy=snapshot(data);
  assert.deepEqual(Object.keys(copy.jobs),[jobId]);
  assert.deepEqual(copy.saved,{[jobId]:true});
  assert.equal(copy.applications[jobId].notes,'Entrevista marcada');
  assert.equal(copy.manual[manualId].title,'Analista');
  assert.equal(copy.profile.resumeName,undefined);
  assert.equal(copy.preferences.theme,undefined);
  assert(!JSON.stringify(copy).includes('chave local'));
  assert(!JSON.stringify(copy).includes('/local/CV.pdf'));
});

test('preserva edições feitas em dois dispositivos e solicita nova tentativa em caso de conflito',async ()=>{
  const baseline=snapshot(workspace());
  const local=workspace();
  local.profile.course='Design';
  const remote=structuredClone(baseline);
  remote.profile.skills=['Figma'];
  const written=[];
  const service={
    async readState() { return {revision:written.length+1,payload:remote}; },
    async writeState(_id,version,payload) {
      written.push(version.revision);
      if (written.length===1) return false;
      assert.equal(payload.profile.course,'Design');
      assert.deepEqual(payload.profile.skills,['Figma']);
      local.profile.experience='Edição durante o envio';
      return true;
    }
  };
  const result=await reconcile(service,'test-account',baseline,()=>local);
  assert.deepEqual(written,[1,2]);
  assert.equal(result.data.profile.course,'Design');
  assert.deepEqual(result.data.profile.skills,['Figma']);
  assert.equal(result.data.profile.experience,'Edição durante o envio');
  assert.equal(result.data.cloudBase.profile.experience,undefined);
  assert.equal(result.pending,true);
});

test('mantém o perfil da conta ao importar candidaturas antigas e preserva o PDF local',()=>{
  const legacy=workspace();
  legacy.profile.course='Administração';
  legacy.manualApplications=[{id:manualId,company:'Empresa exemplo',title:'Assistente'}];
  const current=workspace();
  current.profile.course='Design';
  current.profile.resumeName='';
  current.resumePath='';
  const merged=importHistory(current,legacy,true);
  assert.equal(merged.profile.course,'Design');
  assert.equal(merged.manualApplications[0].id,manualId);
  assert.equal(merged.resumePath,legacy.resumePath);
  assert.equal(merged.legacyImported,true);
});

test('aceita apenas a chave pública e mantém o token só na memória sem armazenamento seguro',()=>{
  const dir=mkdtempSync(path.join(tmpdir(),'hunter-account-'));
  try {
    const filename=path.join(dir,'session');
    const env={JOB_HUNTER_SUPABASE_URL:'https://example.supabase.co',JOB_HUNTER_SUPABASE_KEY:'sb_secret_example'};
    assert.equal(readConfig(filename,env),null);
    env.JOB_HUNTER_SUPABASE_KEY='sb_publishable_example';
    assert.equal(readConfig(filename,env)?.url,env.JOB_HUNTER_SUPABASE_URL);
    assert.equal(checkedEmail('  Exemplo@Example.com '),'exemplo@example.com');
    const storage=encryptedStorage(filename,{isEncryptionAvailable:()=>true,getSelectedStorageBackend:()=>'basic_text'});
    storage.setItem('token','token simulado');
    assert.equal(storage.getItem('token'),'token simulado');
    assert.equal(existsSync(filename),false);
    storage.clear();
    assert.equal(storage.getItem('token'),null);
  } finally { rmSync(dir,{recursive:true}); }
});

test('aceita o retorno do Google apenas no endereço local criado para a tentativa',async ()=>{
  let redirectTo;
  const auth={
    async signInWithOAuth({provider,options}) {
      assert.equal(provider,'google');
      redirectTo=options.redirectTo;
      assert.match(redirectTo,/^http:\/\/127\.0\.0\.1:\d+\/job-hunter\/auth\/callback\/[\w-]+$/);
      return {data:{url:'https://example.supabase.co/auth/v1/authorize'}};
    },
    async exchangeCodeForSession(code) {
      assert.equal(code,'valid-code');
      return {data:{session:{user:{id:'test-account'}}}};
    }
  };
  const openExternal=async (url)=>{
    assert.match(url,/^https:/);
    const unrelated=new URL(redirectTo);
    unrelated.pathname='/incorrect';
    assert.equal((await fetch(unrelated)).status,404);
    const callback=new URL(redirectTo);
    callback.searchParams.set('code','valid-code');
    assert.equal((await fetch(callback)).status,200);
  };
  assert.equal((await googleLogin(auth,openExternal)).id,'test-account');
});

test('carrega as notas da versão atual para a aba Atualizações',()=>{
  const notes=changelog(path.join(__dirname,'..','CHANGELOG.md'));
  assert.equal(notes[0].title.split(/\s/)[0],require('../package.json').version);
  assert(notes[0].items.length>0);
});
