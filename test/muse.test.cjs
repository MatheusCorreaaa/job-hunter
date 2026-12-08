'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {museJobToJob,profile,fingerprints,sourceForUrl}=require('../job-model.cjs');
const {radarPreferences}=require('../src/workflow.js');
const {snapshot}=require('../account-sync.cjs');
const example=require('../supabase/examples/muse-jobs.json').jobs[0];

const now=Date.parse('2026-12-08T12:00:00Z');
const settings={modes:['Remoto','Híbrido','Presencial'],includeSaoPaulo:true,includeInternational:false};
const owner='00000000-0000-4000-8000-000000000001';
const other='00000000-0000-4000-8000-000000000002';
const secret='a'.repeat(64);
const endpoint='https://example.com/functions/v1/muse-jobs-ingest';
const model=(row=example,preferences=settings)=>museJobToJob(row,profile,preferences,now);

test('recalcula a aderência, mantém o link de candidatura e deduplica vagas do Muse',()=>{
  const job=model({...example,apply_url:example.apply_url+'?source=portal',score:0});
  const repeated=model({...example,source_url:example.source_url+'/?utm_source=muse'});
  assert.equal(job.id,repeated.id);
  assert.equal(job.channel,'Muse');
  assert.equal(job.location,'Brasil');
  assert.ok(job.score>0);
  assert.ok(job.applyUrl.endsWith('?source=portal'));
  assert.equal(job.verifiedAt,undefined);
  assert.ok(fingerprints(job).some((key)=>fingerprints(repeated).includes(key)));
  assert.equal(sourceForUrl(new URL('https://empresa.com.br/vaga')),undefined);

  const state={profile,settings,saved:[],applications:{},manualApplications:[],jobs:[job]};
  assert.deepEqual(snapshot(state).jobs,{});
  assert.equal(snapshot({...state,saved:[job.id]}).jobs[job.id].channel,'Muse');
});

test('aplica a cobertura padrão e as preferências da conta a vagas recebidas',()=>{
  assert.equal(model({...example,location:'Portugal'}),null);
  assert.equal(model({...example,location:''}),null);
  assert.equal(model({...example,valid_through:'2026-12-07T12:00:00-03:00'}),null);
  assert.equal(model({...example,published_at:'2026-10-27'}),null);
  assert.equal(model({...example,apply_url:'https://127.0.0.1/vaga'}),null);

  const rio=model({...example,mode:'Presencial',location:'',city:'Rio de Janeiro',state:'RJ'});
  assert.equal(rio.regionKey,'rio');
  assert.equal(model({...example,mode:'Presencial',location:'Niterói, RJ'}),null);
  assert.equal(model({...example,mode:'Híbrido',location:'São Paulo, SP'},{...settings,includeSaoPaulo:false}),null);
  const radar=radarPreferences({levels:['Estágio'],areas:['Software'],remoteLocations:['Portugal']});
  assert.deepEqual(model({...example,location:'Portugal'},{...settings,radar}).remoteLocations,['Portugal']);
  assert.equal(model({...example,location:'Brasil'},{...settings,radar}),null);
});

async function harness(store={},options={}) {
  const {createIngestHandler}=await import('../supabase/functions/muse-jobs-ingest/handler.mts');
  const calls=[];
  const handler=createIngestHandler({secret,owner,clock:()=>now,store:{
    recentUrls:async(...args)=>{calls.push(['GET',...args]);return [example.source_url];},
    upsertJobs:async(...args)=>{calls.push(['POST',...args]);return {inserted:args[1].length,updated:0};},
    ...store
  },...options});
  const post=(body,key=secret)=>handler(new Request(endpoint,{
    method:'POST',headers:{'x-muse-secret':key},body:JSON.stringify(body)
  }));
  const get=(userId=owner)=>handler(new Request(endpoint+'?user_id='+userId+'&offset=1000',{headers:{'x-muse-secret':secret}}));
  return {calls,post,get};
}

test('rejeita credencial inválida e impede outro destinatário de ler ou gravar',async ()=>{
  const {calls,post,get}=await harness();
  assert.equal((await post({user_id:owner,jobs:[example]},'b'.repeat(64))).status,401);
  assert.equal((await post({user_id:other,jobs:[example]})).status,403);
  assert.equal((await get(other)).status,403);
  assert.deepEqual(calls,[]);
  assert.deepEqual(await (await get()).json(),{source_urls:[example.source_url],next_offset:null});
  assert.deepEqual(calls,[['GET',owner,'2026-11-08T12:00:00.000Z',1000,1000]]);
});

test('autoriza a ponte com o hash guardado no banco e falha sem configuração',async ()=>{
  const config={user_id:owner,secret_hash:createHash('sha256').update(secret).digest('hex')};
  const {calls,get,post}=await harness({},{
    secret:'',owner:'',readCredentials:async()=>config
  });
  assert.equal((await post({user_id:owner,jobs:[example]},'b'.repeat(64))).status,401);
  assert.equal((await get(other)).status,403);
  assert.deepEqual(calls,[]);
  assert.equal((await get()).status,200);
  const missing=await harness({},{secret:'',owner:'',readCredentials:async()=>null});
  assert.equal((await missing.get()).status,503);
  const precedence=await harness({},{readCredentials:async()=>{throw new Error('Indisponível');}});
  assert.equal((await precedence.get()).status,200);
});

test('valida o lote e envia uma linha por URL canônica ao banco',async ()=>{
  const {calls,post}=await harness();
  const response=await post({user_id:owner,jobs:[
    example,
    {...example,source_url:example.source_url+'/?utm_source=muse',apply_url:example.apply_url+'?source=portal'},
    {...example,source_url:'https://usuario:senha@example.com/vaga'},
    {...example,type:'Inexistente'},
    {...example,mode:'Inexistente'},
    {...example,published_at:'2026-11-31'},
    {...example,valid_through:'2026-12-07T17:00:00Z'},
    {...example,location:''}
  ]});
  assert.equal(response.status,200);
  const result=await response.json();
  assert.equal(result.inserted,1);
  assert.equal(result.updated,0);
  assert.equal(result.skipped,7);
  assert.equal(result.errors.length,6);
  assert.equal(calls[0][1],owner);
  assert.equal(calls[0][2][0].source_url,example.source_url);
  assert.ok(calls[0][2][0].apply_url.endsWith('?source=portal'));
});

test('limita o tamanho da requisição e mantém detalhes do banco fora da resposta',async ()=>{
  const {post}=await harness({upsertJobs:async()=>{throw new Error('informação interna do banco');}});
  assert.equal((await post({user_id:owner,jobs:[example],extra:'x'.repeat(1024*1024)})).status,413);
  const error=await post({user_id:owner,jobs:[example]});
  assert.equal(error.status,500);
  assert.deepEqual(await error.json(),{error:'Falha ao consultar ou registrar vagas'});
});
