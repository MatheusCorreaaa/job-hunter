'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');

const query={keywords:'Analista de dados',location:'São Paulo, SP'};
const request=(queries,token='valid-session')=>new Request('https://project.example/jooble-search',{
  method:'POST',
  headers:token?{Authorization:'Bearer '+token}:{},
  body:JSON.stringify({queries})
});

test('confere a sessão e o tamanho da busca antes de consultar a Jooble',async ()=>{
  const {createJoobleHandler}=await import('../supabase/functions/jooble-search/handler.mts');
  const handler=createJoobleHandler({
    key:'local-fixture',authenticate:async (token)=>token==='valid-session'?'user':null,
    reserve:()=>assert.fail('A cota só pode ser reservada para uma busca válida'),
    fetcher:()=>assert.fail('A Jooble só pode ser consultada com uma sessão válida')
  });
  assert.equal((await handler(request([query],'invalid'))).status,401);
  assert.equal((await handler(request([query],null))).status,401);
  assert.equal((await handler(request(Array(5).fill(query)))).status,400);
  assert.equal((await handler(request([{...query,location:''}]))).status,400);
});

test('envia apenas a busca à API, aplica a cota e retorna candidatos com links de vagas',async ()=>{
  const {createJoobleHandler}=await import('../supabase/functions/jooble-search/handler.mts');
  const handler=createJoobleHandler({
    key:'local-fixture',
    authenticate:async ()=>'user',
    reserve:async (id,count)=>{
      assert.equal(id,'user');
      assert.equal(count,2);
      return 1;
    },
    fetcher:async (address,options)=>{
      assert.equal(address,'https://br.jooble.org/api/local-fixture');
      assert.equal(options.method,'POST');
      assert.equal(options.redirect,'error');
      assert.deepEqual(JSON.parse(options.body),{...query,page:1,ResultOnPage:12});
      return Response.json({jobs:[
        {link:'https://br.jooble.org/jdp/123',title:'Analista de dados',company:'Empresa',updated:'2026-11-25'},
        {link:'https://jooble.org.evil.example/jdp/123',title:'Link incorreto'},
        {link:'https://br.jooble.org/api/local-fixture',title:'Endereço da API'}
      ]});
    }
  });
  const response=await handler(request([query,{...query,location:'Rio de Janeiro'}]));
  assert.equal(response.status,200);
  assert.deepEqual(await response.json(),{results:[
    {jobs:[{url:'https://br.jooble.org/jdp/123',title:'Analista de dados',company:'Empresa'}]},
    {issue:'http-429'}
  ]});
});

test('sinaliza a chave ausente e a recusa da Jooble sem expor credenciais',async ()=>{
  const {createJoobleHandler}=await import('../supabase/functions/jooble-search/handler.mts');
  const params={
    authenticate:async ()=>'user',reserve:async ()=>1,
    fetcher:async ()=>new Response('Mensagem privada do provedor',{status:403})
  };
  const unconfigured=await createJoobleHandler({...params,key:''})(request([query]));
  assert.deepEqual(await unconfigured.json(),{results:[{issue:'jooble-unconfigured'}]});
  const refused=await createJoobleHandler({...params,key:'local-fixture'})(request([query]));
  assert.deepEqual(await refused.json(),{results:[{issue:'jooble-credentials'}]});
});
