'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {parsePage,scan,publicListings}=require('../jobs.cjs');
const {profile,jobLevels,fitRadar}=require('../job-model.cjs');
const {radarPreferences,searchCoverage}=require('../src/workflow.js');
const {place}=require('../geography.cjs');

const now=Date.parse('2026-11-25T12:00:00Z');
const original='https://www.glassdoor.com.br/job-listing/jv?jl=123456789';
const user={...profile,course:'Design Gráfico',graduation:'2028-12',skills:['Figma','Adobe Illustrator']};
const radar=radarPreferences({
  titles:'Designer de Produto',areas:'Design',levels:['Pleno','Sênior'],
  locations:'Curitiba, PR\nLisboa, Portugal',remoteLocations:'Portugal\nBrasil',useCourse:true
});
const settings={modes:['Presencial','Híbrido','Remoto'],sourceIds:['glassdoor'],googleSearch:false,firecrawl:true,radar};

function ad(properties={}) {
  const data={
    '@type':'JobPosting',title:'Designer de Produto Pleno',hiringOrganization:{name:'Empresa de Design'},
    datePosted:'2026-11-24',description:'<p>Requisitos</p><ul><li>Figma e Adobe Illustrator</li></ul>',
    jobLocation:{address:{addressLocality:'Curitiba',addressRegion:'Paraná',addressCountry:'BR'}},
    ...properties
  };
  return '<html><main><script type="application/ld+json">'+JSON.stringify(data)+
    '</script><a href="https://example.com/candidatura">Candidatar-se</a></main></html>';
}

test('classifica a senioridade e identifica competências de uma área fora de tecnologia',()=>{
  assert.deepEqual(jobLevels('Analista de Comunicação Sênior'),['Sênior','Analista']);
  assert.deepEqual(jobLevels('Trainee Comercial'),['Trainee']);
  const found=parsePage(ad(),original,{},user,now,settings);
  assert.equal(found.kind,'verified');
  assert.equal(found.job.type,'Pleno');
  assert.equal(found.job.channel,'Glassdoor');
  assert.equal(found.job.location,'Curitiba, PR, Brasil');
  assert.deepEqual(found.job.skills,['Figma','Adobe Illustrator']);
  assert.equal(parsePage(ad({title:'Designer de Produto Júnior'}),original,{},user,now,settings).kind,'filtered');
  assert.equal(parsePage(ad({title:'Analista Contábil Pleno',description:'Contabilidade fiscal'}),original,{},user,now,settings).kind,'filtered');
});

test('aceita uma segunda localidade e verifica a elegibilidade para remoto',()=>{
  const lisbon=ad({jobLocation:'Lisboa, Portugal'});
  assert.equal(parsePage(lisbon,original,{},user,now,settings).job.location,'Lisboa, Portugal');
  const remote={jobLocationType:'TELECOMMUTE',applicantLocationRequirements:{name:'Portugal'}};
  const found=parsePage(ad(remote),original,{},user,now,settings);
  assert.deepEqual(found.job.remoteLocations,['Portugal']);
  assert.equal(searchCoverage(found.job,settings.modes,{...radar,remoteLocations:['Brasil']}),false);
  assert.equal(parsePage(ad({...remote,applicantLocationRequirements:{name:'Estados Unidos'}}),original,{},user,now,settings).kind,'filtered');
  const latam=parsePage(ad({...remote,applicantLocationRequirements:{name:'LATAM'}}),original,{},user,now,settings);
  assert.deepEqual(latam.job.remoteLocations,['Brasil']);
  assert.equal(place({jobLocation:'Rio de Janeiro - RJ'},{},'').regionKey,'rio');
});

test('busca por palavras-chave, resolve um anúncio do Google e confirma a página do Glassdoor',async ()=>{
  const redirected='https://www.google.com/url?q='+encodeURIComponent(
    'https://www.glassdoor.com.br/partner/jobListing.htm?jobListingId=123456789'
  );
  const queries=[];
  const fetcher=async (address,options)=>{
    const target=new URL(address);
    if (target.hostname==='api.firecrawl.dev') {
      queries.push(JSON.parse(options.body).query);
      return Response.json({data:{web:[{url:redirected,title:'Designer de Produto Pleno'}]}});
    }
    if (address===original) return new Response(ad(),{headers:{'content-type':'text/html'}});
    return new Response('<html><title>Vagas</title></html>');
  };
  const report=await scan({settings,user,now,fetcher});
  assert.ok(queries.some((q)=>q.includes('Designer de Produto') && q.includes('"Lisboa"')));
  assert.deepEqual(report.jobs.map(({sourceUrl,channel})=>[sourceUrl,channel]),[[original,'Glassdoor']]);
  assert.equal((await scan({settings,user,now,fetcher,importUrl:redirected})).kind,'verified');
  assert.equal((await scan({settings,user,now,fetcher,importUrl:'https://www.google.com/search?q=vagas'})).kind,'unverified');
  assert.ok(publicListings('indeed',settings,user).some(({url})=>new URL(url).searchParams.get('l')==='Curitiba, PR'));
});

test('usa o curso como termo e rejeita vagas expiradas ou sem candidatura verificável',()=>{
  const courseRadar={...radar,titles:[],areas:[],useCourse:true};
  assert.ok(fitRadar({title:'Analista Pleno',type:'Pleno',required:['Design Gráfico'],preferred:[],description:''},user,courseRadar,now));
  assert.equal(parsePage(ad({datePosted:'2026-09-01'}),original,{},user,now,settings).kind,'closed');
  const noLink=ad().replace('<a href="https://example.com/candidatura">Candidatar-se</a>','');
  assert.equal(parsePage(noLink,original,{},user,now,settings).kind,'unverified');
});

test('distingue um anúncio encerrado de uma menção a vagas encerradas no rodapé',()=>{
  const withFooter=ad().replace('</main>','<p>Consulte outras vagas encerradas no portal.</p></main>');
  assert.equal(parsePage(withFooter,original,{},user,now,settings).kind,'verified');
  const closed=ad().replace('</main>','<p role="alert">Vaga encerrada</p></main>');
  assert.equal(parsePage(closed,original,{},user,now,settings).kind,'closed');
});

test('busca o Super Estágios por cidade e palavras-chave e aceita sinônimos da área de software',()=>{
  const softwareRadar=radarPreferences({levels:['Estágio','Júnior'],locations:'Rio de Janeiro, RJ\nLisboa, Portugal',useCourse:true});
  const softwareSettings={...settings,radar:softwareRadar};
  const pages=publicListings('superestagios',softwareSettings,profile).map(({url})=>new URL(url));
  assert.ok(pages.some(({pathname})=>pathname==='/vagas/rio-de-janeiro'));
  assert.ok(!pages.some(({pathname})=>pathname==='/vagas/lisboa'));
  assert.ok(pages.some(({searchParams})=>searchParams.get('q')===profile.course));
  assert.ok(fitRadar({title:'Desenvolvedora Júnior',type:'Júnior',required:[],preferred:[],description:''},profile,softwareRadar,now));
  assert.ok(fitRadar({title:'Estágio em ADS',type:'Estágio',required:[],preferred:[],description:''},profile,softwareRadar,now));
  assert.equal(fitRadar({title:'Analista de RH Júnior',type:'Júnior',required:[],preferred:[],description:''},profile,softwareRadar,now),null);
  assert.equal(fitRadar({title:'Especialista em Google Ads Júnior',type:'Júnior',required:['Google Ads'],preferred:[],description:''},profile,softwareRadar,now),null);
  assert.equal(fitRadar({title:'Advogado Júnior Trabalhista',type:'Júnior',required:[],preferred:[],description:'Análise de processos, desenvolvimento profissional e familiaridade com sistemas jurídicos'},profile,softwareRadar,now),null);
  assert.equal(fitRadar({title:'Programador de PCP Jr',type:'Júnior',required:['Excel'],preferred:[],description:'Planejamento e controle da produção'},profile,softwareRadar,now),null);
});

test('continua por outras fontes após bloqueio e informa quantos anúncios foram confirmados',async ()=>{
  const blockedUrl='https://www.linkedin.com/jobs/view/123456789';
  let linkedInRequests=0;
  let scrapeRequests=0;
  const fetcher=async (address,options)=>{
    const target=new URL(address);
    if (target.hostname==='www.linkedin.com') {
      linkedInRequests++;
      return new Response(null,{status:429});
    }
    if (address===original) return new Response(ad(),{headers:{'content-type':'text/html'}});
    if (target.pathname==='/v2/search') {
      assert.equal(options.headers.authorization,undefined);
      return Response.json({data:{web:[{url:original,title:'Designer de Produto Pleno'},{url:blockedUrl,title:'Designer de Produto Pleno'}]}});
    }
    if (target.pathname==='/v2/scrape') scrapeRequests++;
    return new Response('<html><title>Vagas</title></html>');
  };
  const report=await scan({settings:{...settings,sourceIds:['glassdoor','linkedin']},user,now,fetcher});
  assert.equal(report.jobs.length,1);
  assert.equal(linkedInRequests,1);
  assert.equal(scrapeRequests,0);
  assert.equal(report.sources.linkedin,'limited');
  assert.equal(report.sources.firecrawl,'partial');
  assert.deepEqual(report.sourceCounts.glassdoor,{reviewed:1,confirmed:1,matched:1});
  assert.deepEqual(report.totals,{reviewed:2,confirmed:1,matched:1});
});

test('confirma um anúncio público encontrado na web quando a lista do portal é recusada',async ()=>{
  const fetcher=async (address)=>{
    if (address===original) return new Response(ad(),{headers:{'content-type':'text/html'}});
    if (new URL(address).hostname==='api.firecrawl.dev') return Response.json({data:{web:[{url:original,title:'Designer de Produto Pleno'}]}});
    return new Response(null,{status:403});
  };
  const report=await scan({settings,user,now,fetcher});
  assert.equal(report.jobs.length,1);
  assert.equal(report.sources.glassdoor,'partial');
  assert.deepEqual(report.sourceIssues.glassdoor,['http-403']);
});

test('consulta o Google por padrão e inclui somente vagas confirmadas na origem',async ()=>{
  const company='https://job-boards.greenhouse.io/studio/jobs/12345';
  const expiredCompany='https://job-boards.greenhouse.io/studio/jobs/67890';
  const queries=[];
  const fetcher=async (address,{redirect}={})=>{
    const target=new URL(address);
    if (target.hostname==='www.google.com') {
      assert.equal(redirect,'manual');
      queries.push(target.searchParams);
      const result=(url)=>'<a href="/url?q='+encodeURIComponent(url)+'"><h3>Designer de Produto Pleno</h3></a>';
      return new Response('<main>'+result(company)+result(expiredCompany)+
        '<div id="tads">'+result('https://job-boards.greenhouse.io/studio/jobs/111')+'</div></main>');
    }
    assert.ok([company,expiredCompany].includes(address));
    return new Response(ad(address===expiredCompany?{datePosted:'2026-08-01'}:{}),{headers:{'content-type':'text/html'}});
  };
  const {googleSearch,...defaultGoogle}=settings;
  const result=await scan({settings:{...defaultGoogle,sourceIds:[],firecrawl:false},user,now,fetcher});
  assert.ok(queries.some((query)=>query.get('q').includes('Designer de Produto') && query.get('q').includes('Curitiba')));
  assert.ok(queries.some((query)=>query.get('q').includes('remoto')));
  assert.ok(queries.every((query)=>query.get('tbs')==='qdr:m' && query.get('gl')==='br'));
  assert.deepEqual(result.jobs.map(({sourceUrl,channel})=>[sourceUrl,channel]),[[company,'Site de carreiras']]);
  assert.deepEqual(result.sourceCounts.google,{reviewed:2,confirmed:2,matched:1});
  assert.equal(result.sources.google,'ok');
});

for (const [restriction,reply] of [
  ['verificação de acesso',()=>new Response(null,{status:302,headers:{location:'https://www.google.com/sorry/index'}})],
  ['um navegador',()=>new Response('<noscript><meta http-equiv="refresh" content="0;url=/httpservice/retry/enablejs?sei=123"></noscript>')]
]) {
  test('mantém o Firecrawl quando o Google exige '+restriction,async ()=>{
    let googleRequests=0;
    let firecrawlRequests=0;
    const fetcher=async (address)=>{
      const target=new URL(address);
      if (target.hostname==='www.google.com') {
        googleRequests++;
        return reply();
      }
      if (target.hostname==='api.firecrawl.dev') {
        firecrawlRequests++;
        return Response.json({data:{web:[{url:original,title:'Designer de Produto Pleno'}]}});
      }
      if (address===original) return new Response(ad(),{headers:{'content-type':'text/html'}});
      return new Response('<html><title>Vagas</title></html>');
    };
    const report=await scan({settings:{...settings,googleSearch:true},user,now,fetcher});
    assert.equal(googleRequests,1);
    assert.ok(firecrawlRequests>0);
    assert.equal(report.jobs.length,1);
    assert.equal(report.sources.google,'error');
    assert.deepEqual(report.sourceIssues.google,['search-restricted']);
    assert.equal(report.sources.firecrawl,'ok');
  });
}

test('usa o navegador quando o Google exige JavaScript e verifica a vaga na origem',async ()=>{
  const employer='https://job-boards.greenhouse.io/studio/jobs/12345';
  const rendered=[];
  const fetcher=async (address)=>{
    if (new URL(address).hostname==='www.google.com') {
      return new Response('<noscript><meta http-equiv="refresh" content="0;url=/httpservice/retry/enablejs"></noscript>');
    }
    assert.equal(address,employer);
    return new Response(ad(),{headers:{'content-type':'text/html'}});
  };
  const renderGooglePage=async (address,signal)=>{
    assert.equal(signal.aborted,false);
    rendered.push(address);
    return {url:address,html:'<a href="'+employer+'"><h3>Designer de Produto Pleno</h3></a>'};
  };
  const report=await scan({settings:{...settings,sourceIds:[],firecrawl:false,googleSearch:true},user,now,fetcher,renderGooglePage});
  assert.equal(report.sources.google,'ok');
  assert.ok(rendered.length>0);
  assert.equal(report.googleSearchUrl,rendered[0]);
  assert.deepEqual(report.jobs.map(({sourceUrl})=>sourceUrl),[employer]);
});

test('não tenta abrir verificação humana em segundo plano depois de uma recusa',async ()=>{
  let rendered=0;
  const report=await scan({
    settings:{...settings,sourceIds:[],firecrawl:false,googleSearch:true},user,now,
    fetcher:async()=>new Response(null,{status:302,headers:{location:'https://www.google.com/sorry/index'}}),
    renderGooglePage:async()=>{rendered++;return null;}
  });
  assert.equal(rendered,0);
  assert.deepEqual(report.sourceIssues.google,['search-restricted']);
});
