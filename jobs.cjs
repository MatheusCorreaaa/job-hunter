'use strict';

const {createHash} = require('node:crypto');
const {load} = require('cheerio');
const {decodeHTML} = require('entities');
const {
  DAY,profile,MODES,url,text,norm,full,fresh,expired,canonical,senior,junior,internship,relevant,excluded,
  skills,gupyHost,fit,fitRadar,jobLevels,careerTerms,sourceForUrl,manualJobDetails,matchesDefaultArea,fingerprints,localDate,nextDaily
}=require('./job-model.cjs');
const JOB_SOURCES=require('./src/sources.js');
const {searchText}=require('./src/workflow.js');
const {place,coverageAllows,authorizationNotes,brazilianCities} = require('./geography.cjs');
const {fetch: httpFetch,EnvHttpProxyAgent} = require('undici');
const {getCACertificates,setDefaultCACertificates} = require('node:tls');

let publicDispatcher;
function publicFetch(address, options) {
  if (!publicDispatcher) {
    if (getCACertificates && setDefaultCACertificates) {
      setDefaultCACertificates([...new Set([...getCACertificates('default'),...getCACertificates('system')])]);
    }
    publicDispatcher=new EnvHttpProxyAgent();
  }
  return httpFetch(address,{...options,dispatcher:publicDispatcher});
}
const closed = /(?:vaga (?:encerrada|expirada|indisponivel|fechada|preenchida)|inscricoes (?:encerradas|finalizadas)|candidaturas (?:encerradas|finalizadas)|job (?:is )?no longer (?:available|accepting)|applications (?:are )?closed|this job has expired|no longer accepting applications|vaga nao encontrada|nao aceita mais candidaturas|nao esta mais aceitando candidaturas|job not found)/;
const optional = /(?:^|\b)(?:diferencia(?:l|is)|desejave(?:l|is)|nice to have|preferred|bonus points|sera um plus|pontos extras|nao obrigatorio)(?:\b|$)/;
const requirementHeading = /^(?:requisitos(?: e qualificacoes| necessarios| obrigatorios)?|formacao e experiencias desejaveis|qualificacoes|qualifications|requirements(?: and qualifications)?|minimum qualifications|what we (?:require|are looking for|expect)|your (?:skills|profile)|perfil pretendido|o que (?:voce precisa|buscamos|esperamos)|necessario|what you(?:'ll)? need|o que esperamos de voce)(?:\s*:|\s*$)/;
const neutralHeading = /^(?:responsabilidades|atividades|atribuicoes|beneficios|informacoes adicionais|etapas do processo|sobre |descricao|responsibilities|what you.ll do|additional information|about |benefits)(?:\b|$)/;

function employerListing(address) {
  return /(?:^|\.)(?:greenhouse\.io|lever\.co|ashbyhq\.com|myworkdayjobs\.com|smartrecruiters\.com)$/.test(address.hostname) &&
    /\/jobs?\/|\/job-posting\/|\/posting\/|\/[^/]+\/[a-f0-9-]{20,}/i.test(address.pathname);
}

function postingUrl(address, id) {
  const parsed = url(address);
  if (!parsed) return '';
  if (gupyHost(parsed.hostname) && /^\d+$/.test(String(id ?? ''))) return parsed.origin+'/jobs/'+id;
  return canonical(parsed.href);
}

function array(value) { return Array.isArray(value) ? value : value ? [value] : []; }

function findPosting(object) {
  if (Array.isArray(object)) return object.map(findPosting).find(Boolean);
  if (object && typeof object==='object') {
    if (array(object['@type']).some((item)=>norm(item)==='jobposting')) return object;
    return findPosting(object['@graph']);
  }
  return undefined;
}

function structured($) {
  const values = [...$('script[type="application/ld+json"]').map((_,element)=>$(element).html()).get(),
    ...$('meta[itemprop],meta[name],meta[property]').map((_,element)=>{
      const name=$(element).attr('itemprop') || $(element).attr('name') || $(element).attr('property') || '';
      const content=$(element).attr('content') || '';
      return /json|job/i.test(name) || content.includes('JobPosting') ? content : '';
    }).get()];
  for (const value of values) {
    if (!value?.includes('JobPosting')) continue;
    const json=value.includes('&quot;@') && !value.includes('"@type"') ? decodeHTML(value) : value;
    try {
      const posting=findPosting(JSON.parse(json));
      if (posting) return posting;
    } catch {
      try {
        // A few portals emit raw line breaks inside JSON-LD strings.
        const escaped=json.replace(/"(?:\\.|[^"\\])*"/gs,(literal)=>literal.replace(/[\u0000-\u001f]/g,(character)=>JSON.stringify(character).slice(1,-1)));
        const posting=findPosting(JSON.parse(escaped));
        if (posting) return posting;
      } catch {}
    }
  }
  return undefined;
}

function sections(description, posting) {
  const html=/&lt;[a-z]/i.test(description) ? decodeHTML(description) : description;
  const markup=/<(?:p|ul|li|div|br)[\s>]/i.test(html) ? html.replace(/\r?\n[ \t]*/g,' ') : html.replace(/\r\n?/g,'\n');
  const $ = load('<main>'+markup+'</main>');
  $('script,style,noscript').remove();
  $('br').replaceWith('\n');
  $('h1,h2,h3,h4,h5,p,li,div').each((_,element)=>$(element).append('\n'));
  const lines=$('main').text().split(/\n/).map(text).filter(Boolean);
  const required=[], preferred=[];
  let heading='';
  for (const original of lines) {
    const line=original.replace(/^[-•*]\s*/,'');
    const parsed=norm(line);
    if (optional.test(parsed) && (/^.{0,52}:?$/.test(parsed) || /^(?:diferencial|desej[aá]vel|preferred)\s*:/.test(parsed))) {
      heading='preferred';
      const remainder=text(line.split(/:(.*)/s)[1]);
      if (remainder) preferred.push(remainder);
      continue;
    }
    if (requirementHeading.test(parsed) && line.length<75) {
      heading='required';
      const remainder=text(line.split(/:(.*)/s)[1]);
      if (remainder) required.push(remainder);
      continue;
    }
    if (neutralHeading.test(parsed) && line.length<65) { heading=''; continue; }
    if (heading && line.length>4) (heading==='required' && !optional.test(parsed) ? required : preferred).push(line);
  }
  for (const raw of [...array(posting.qualifications),...array(posting.experienceRequirements)]) {
    const entry=typeof raw==='string' ? text(load(raw).text()) : '';
    if (entry && !optional.test(norm(entry))) required.push(entry);
  }
  return {lines,required:[...new Set(required)],preferred:[...new Set(preferred)]};
}

function applyLink($, base) {
  const links=$('a[href]').filter((_,el)=>{
    const element=$(el);
    const label=norm(element.text()+' '+(element.attr('aria-label') || ''));
    return /^(?:candidatar(?:-se|-me| agora)|inscrever-se|inscreva-me|inscreve-te|quero me candidatar|inscreva-se(?: nesta vaga)?|aplicar agora|apply(?: for this (?:job|position)| now)?|candidate-se(?: agora)?|enviar candidatura|tenho interesse)(?:\b|$)/.test(label) ||
      /^(?:apply-link|fixed-applyButton|job-cta-link)$/.test(element.attr('data-testid') ?? '');
  });
  for (const element of links) {
    const address=url($(element).attr('href'),base);
    if (address && canonical(address.href)!==canonical(base)) return address.href;
  }
  const button=$('button:not([disabled])').filter((_,el)=>/^(?:candidatar-se|candidatar-me|candidatar agora|candidate-se|apply now|apply for this job)(?:\b|$)/.test(norm($(el).text())));
  const source=sourceForUrl(new URL(base));
  if (button.length || (source?.id==='infojobs' && links.length) ||
      (source?.id==='superestagios' && $('form input[name="id_vaga"]').length)) return canonical(base);
  return '';
}

function linkedinPosting($, candidate, now) {
  const title=text($('main h1').first().text());
  const company=text($('.topcard__org-name-link').first().text());
  const location=text($('.topcard__flavor--bullet').first().text());
  const description=$('.show-more-less-html__markup').first().html();
  if (!title || !company || !location || !description) return null;
  const exact=$('.top-card-layout time[datetime]').first().attr('datetime') || candidate.publishedAt;
  const age=norm($('.top-card-layout .posted-time-ago__text').first().text());
  const amount=age.match(/(?:ha |^)(\d+) (horas?|hours?|dias?|days?|semanas?|weeks?)(?: atras| ago)?$/);
  const unit=amount && /hora|hour/.test(amount[2]) ? DAY/24 : amount && /semana|week/.test(amount[2]) ? 7*DAY : DAY;
  const elapsed=amount ? Number(amount[1])*unit : null;
  const approximate=!exact && elapsed!==null && elapsed>=0 && elapsed+unit<30*DAY;
  const datePosted=exact || (approximate?new Date(now-elapsed).toISOString():'');
  const level=$('.description__job-criteria-item').first().text();
  return {
    title,hiringOrganization:{name:company},jobLocation:location,description,datePosted,dateEstimated:approximate,
    employmentType:internship.test(norm(level))?'INTERN':undefined
  };
}

function parsePage(html, address, candidate, user, now=Date.now(), settings) {
  const $=load(html);
  const parsed=url(address);
  if (!parsed) return {kind:'unverified'};
  const source=sourceForUrl(parsed);
  if (settings?.sourceIds && source && (!settings.sourceIds.includes(source.id) || source.searchable===false)) return {kind:'filtered'};
  const posting=structured($) || (source?.id==='linkedin'?linkedinPosting($,candidate,now):null);
  const content=$('main .top-card-layout').first();
  const visibleRoot=(content.length?content:$('main').length?$('main'):$('body')).clone();
  visibleRoot.find('script,style,noscript,template,[hidden]').remove();
  const headingStatus=[$('title').text(),...visibleRoot.find('h1,h2,[role="alert"]').map((_,element)=>$(element).text()).get()].join(' ');
  if (closed.test(norm(headingStatus)) || (!posting && closed.test(norm(visibleRoot.text())))) return {kind:'closed'};
  if (!posting && !gupyHost(parsed.hostname)) {
    const official=$('a[href]').map((_,el)=>url($(el).attr('href'),address)).get().find((link)=>link && (
      (gupyHost(link.hostname) && /^\/jobs\/\d+$/.test(link.pathname)) ||
      employerListing(link)
    ));
    return official ? {kind:'original',url:official.href} : {kind:'unverified'};
  }
  if (!posting) return {kind:'unverified'};
  const title=text(posting.title || $('h1').first().text());
  let company=text(posting.hiringOrganization?.name || candidate.company);
  if (source?.id==='riovagas' && norm(company)==='riovagas') {
    const named=load(posting.description || '').text().match(/(?:^|\n)\s*Empresa:\s*([^\n]+)/i)?.[1];
    company=text(named) || 'Empresa não informada';
  }
  const heading=norm(title);
  const isIntern=internship.test(heading)||array(posting.employmentType).some((item)=>norm(item)==='intern')||candidate.type==='vacancy_type_internship';
  const radar=settings?.radar;
  const levels=radar?jobLevels(title,isIntern?'intern':''):[isIntern?'Estágio':'Júnior'];
  const type=levels[0];
  if (!title || !company) return {kind:'unverified'};
  if (radar?!radar.levels.some((level)=>levels.includes(level)):senior.test(heading) || excluded.test(heading) || (!isIntern && !junior.test(heading))) return {kind:'filtered'};
  const publishedAt=full(posting.datePosted) || candidate.publishedAt;
  const validThrough=full(posting.validThrough || candidate.validThrough);
  if (!publishedAt || !Number.isFinite(Date.parse(publishedAt))) return {kind:'unverified',issue:'no-date'};
  if (!fresh(publishedAt,now) || expired(validThrough,now)) return {kind:'closed'};
  const description=posting.description || $('main').html() || '';
  const parsedSections=sections(description,posting);
  const listing=norm(parsedSections.lines.join(' '));
  if (!radar && !matchesDefaultArea(heading,isIntern,listing)) return {kind:'filtered'};
  const publicMode=norm($('main').text()).slice(0,1250);
  const modeHint=!candidate.workplaceType && /(?:^|[/–|-])\s*(?:hibrid[oa]|hybrid)\b/.test(heading) ? 'hybrid' : candidate.workplaceType;
  const locality=place(posting,{...candidate,sourceId:source?.id,workplaceType:modeHint},listing+' '+publicMode+' '+heading,radar);
  if (!locality) return {kind:'filtered'};
  const direct=applyLink($,address);
  if (!direct) return {kind:'unverified',issue:'no-apply'};
  const identity=source && isListing(source.id,parsed) ? cleanListing(parsed,source.id) : canonical(address);
  const channel=source?.name || 'Site de carreiras';
  const job={
    id:createHash('sha256').update(identity).digest('hex').slice(0,24),
    title,company,type,levels,channel,...locality,sourceUrl:identity,applyUrl:direct,publishedAt,dateEstimated:posting.dateEstimated===true,validThrough:validThrough || null,
    verifiedAt:new Date(now).toISOString(),
    workEligibility:locality.regionKey==='international'?authorizationNotes(parsedSections.lines):[],
    sourceMeta:{workplaceType:candidate.workplaceType,city:candidate.city,state:candidate.state,type:candidate.type,sourceId:source?.id},
    required:parsedSections.required.slice(0,24),preferred:parsedSections.preferred.slice(0,18),
    description:parsedSections.lines.join(' ').slice(0,460)
  };
  const details={...job,description:parsedSections.lines.join(' '),required:parsedSections.required,preferred:parsedSections.preferred};
  const match=radar?fitRadar(details,user,radar,now):fit(details,user,now);
  return match ? {kind:'verified',job:{...job,...match}} : {kind:'filtered'};
}

function interleave(groups) {
  const items=[];
  const length=Math.max(0,...groups.map((group)=>group.length));
  for (let i=0;i<length;i++) {
    for (const group of groups) if (i<group.length) items.push(group[i]);
  }
  return items;
}

async function mapPool(items, cap, action) {
  const values=new Array(items.length);
  let index=0;
  await Promise.all(Array.from({length:Math.min(cap,items.length)},async ()=>{
    while (index<items.length) {
      const current=index++;
      try { values[current]={value:await action(items[current])}; }
      catch (error) { values[current]={error}; }
    }
  }));
  return values;
}

async function fetchPage(fetcher, address) {
  let current=url(address);
  const signal=AbortSignal.timeout(8500);
  for (let count=0;current && count<4;count++) {
    const response=await fetcher(current.href,{redirect:'manual',signal,headers:{accept:'text/html,application/xhtml+xml'}});
    if ([301,302,303,307,308].includes(response.status)) { current=url(response.headers.get('location'),current); continue; }
    if ([404,410].includes(response.status)) return {kind:'closed'};
    if (!response.ok) throw httpFailure(response.status);
    if (/\/(?:login|authwall|checkpoint|captcha|sign-?in)(?:\/|$)/i.test(current.pathname)) return {kind:'unverified',issue:'restricted'};
    const type=response.headers.get('content-type') ?? '';
    if (!/text\/html|application\/xhtml/.test(type)) return {kind:'unverified'};
    const reader=response.body.getReader();
    const chunks=[];
    let size=0;
    for (;;) {
      const {value,done}=await reader.read();
      if (done) break;
      size+=value.byteLength;
      if (size>4*1024*1024) { await reader.cancel(); return {kind:'unverified'}; }
      chunks.push(value);
    }
    return {kind:'page',html:Buffer.concat(chunks).toString('utf8'),url:current.href};
  }
  return {kind:'unverified'};
}

async function gupy(feed, settings, user, fetcher, now) {
  const found=[];
  for (let offset=0;offset<150;offset+=50) {
    const params=new URLSearchParams({limit:'50',offset:String(offset),sortBy:'publishedDate',sortOrder:'desc',...feed});
    const response=await fetcher('https://portal.gupy.io/api/job-search/jobs?'+params,{signal:AbortSignal.timeout(9000)});
    if (!response.ok) throw httpFailure(response.status);
    const data=await response.json();
    if (!Array.isArray(data.data)) throw listingFailure('Resposta do portal indisponível');
    for (const record of data.data) {
      const name=norm(record.name);
      const isIntern=record.type==='vacancy_type_internship'||internship.test(name);
      if (!fresh(record.publishedDate,now) || expired(record.applicationDeadline,now)) continue;
      const foundMode={remote:'Remoto',hybrid:'Híbrido','on-site':'Presencial'}[record.workplaceType];
      if (foundMode && !settings.modes.includes(foundMode)) continue;
      let discoveryScore=0;
      if (settings.radar) {
        const levels=jobLevels(record.name,record.type);
        if (!levels.some((level)=>settings.radar.levels.includes(level))) continue;
        const details={title:record.name,type:levels[0],required:[],preferred:[],description:text(record.description)};
        discoveryScore=fitRadar(details,user,settings.radar,now)?.score || 0;
        if (discoveryScore && foundMode && place({}, {...record,sourceId:'gupy'},'',settings.radar)) discoveryScore+=25;
      } else {
        if (senior.test(name)||excluded.test(name)||
            (!isIntern && (!junior.test(name)||!relevant.test(name)))) continue;
        const rio=norm(record.city)==='rio de janeiro' && ['rio de janeiro','rj'].includes(norm(record.state));
        const saoPaulo=norm(record.city)==='sao paulo' && ['sao paulo','sp'].includes(norm(record.state));
        const hybridSP=settings.includeSaoPaulo!==false && foundMode==='Híbrido' && saoPaulo;
        if (foundMode!=='Remoto' && !rio && !hybridSP) continue;
        if (isIntern && !relevant.test(name) && !/\b(tecnologia|ti|informatica|inovacao|sistemas|computacao|dados|desenvolvimento|acelera)\b/.test(name)) continue;
      }
      const address=postingUrl(record.jobUrl,record.id);
      if (address) found.push({url:address,title:record.name,company:record.careerPageName,type:record.type,publishedAt:record.publishedDate,
          validThrough:record.applicationDeadline,workplaceType:record.workplaceType,city:record.city,state:record.state,discoveryScore});
    }
    if (offset+data.data.length >= data.pagination?.total || data.data.length<50 ||
        data.data.some((item)=>Date.parse(item.publishedDate)<now-30*DAY)) break;
  }
  return found.sort((a,b)=>b.discoveryScore-a.discoveryScore);
}

function gupyFeeds(settings,user) {
  if (settings.radar) {
    const terms=discoveryTerms(settings.radar,user).slice(0,7);
    const remote=settings.modes.includes('Remoto')?
      terms.slice(0,5).map((jobName)=>({jobName,workplaceType:'remote'})):[];
    return interleave([remote,terms.map((jobName)=>({jobName}))]);
  }
  const feeds=[];
  if (settings.modes.includes('Remoto')) {
    feeds.push({workplaceType:'remote',type:'vacancy_type_internship'});
    for (const jobName of ['desenvolvedor júnior','desenvolvimento','front-end','software','trainee tecnologia','inteligência artificial']) feeds.push({workplaceType:'remote',jobName});
  }
  if (settings.modes.some((mode)=>mode!=='Remoto')) {
    const local={city:'Rio de Janeiro',state:'Rio de Janeiro'};
    feeds.push({...local,type:'vacancy_type_internship'});
    for (const jobName of ['desenvolvedor','software','programador','front-end','trainee tecnologia','inteligência artificial']) feeds.push({...local,jobName});
  }
  if (settings.includeSaoPaulo!==false && settings.modes.includes('Híbrido')) {
    const hybrid={city:'São Paulo',state:'São Paulo',workplaceType:'hybrid'};
    feeds.push({...hybrid,type:'vacancy_type_internship'});
    for (const jobName of ['desenvolvedor júnior','desenvolvimento','front-end','software']) feeds.push({...hybrid,jobName});
  }
  return feeds;
}

const SEARCH_DOMAINS={
  gupy:'gupy.io/jobs',jobbol:'jobbol.com.br/vaga',linkedin:'linkedin.com/jobs/view',
  indeed:'indeed.com/viewjob',riovagas:'riovagas.com.br/riovagas',vagas:'vagas.com.br/vagas',
  superestagios:'superestagios.com.br/vaga',empregos:'empregos.com.br/vaga',
  infojobs:'infojobs.com.br/vaga-de',solides:'vagas.solides.com.br/vaga',glassdoor:'glassdoor.com.br/job-listing',
  jooble:'jooble.org/jdp'
};

function discoveryTerms(radar,user) {
  const terms=careerTerms(radar,user);
  const software=terms.some((term)=>/\b(?:software|programacao|desenvolvimento (?:web|de (?:software|sistemas))|front end|back end|full stack)\b/.test(searchText(term)));
  if (!software) return terms;
  return [...new Map([...terms.slice(0,3),'desenvolvedor','software','programação','desenvolvimento de sistemas',...terms]
    .map((term)=>[searchText(term),term])).values()];
}

function superEstagiosListings(locations,terms) {
  const origin='https://www.superestagios.com.br/vagas/';
  const cities=brazilianCities(locations).map((city)=>searchText(city).replaceAll(' ','-'));
  return [...cities.slice(0,3).map((city)=>({url:origin+city})),
    ...terms.slice(0,3).map((term)=>({url:origin+'?'+new URLSearchParams({q:term})}))];
}

function isListing(id, address) {
  const route=address.pathname;
  const matchers={
    gupy:/^\/(?:job\/[^/]+|jobs\/\d+)\/?$/,
    jobbol:/^\/vaga\/\d+(?:-[^/]+)?\/?$/,
    linkedin:/^\/jobs\/view\/(?:.+-)?\d+\/?$/,
    riovagas:/^\/riovagas\/[^/]+\/?$/,
    vagas:/^\/vagas\/v\d+(?:\/[^/]+)?\/?$/,
    superestagios:/^\/vaga\/\d+\/?$/,
    empregos:/^\/(?:vaga\/\d+(?:\/[^/]+)?|vagas\/[^/]+(?:\/[^/]+)*\/\d+)\/?$/,
    catho:/^\/vagas\/[^/]+(?:\/[^/]+)*\/\d+\/?$/,
    infojobs:/^\/vaga-de-[^/]+__\d+\.aspx$/i,
    solides:/^\/(?:vaga|vagas|vacancy|vacancies)\/\d+(?:[-/][^/]+)?\/?$/,
    '99jobs':/^\/(?:[^/]+\/jobs|vagas)\/\d+(?:-[^/]+)?\/?$/,
    jooble:/^\/(?:jdp|desc)\/-?\d+\/?$/
  };
  if (id==='glassdoor') return /^\/job-listing\//i.test(route) && /^\d+$/.test(address.searchParams.get('jl') || '');
  if (id==='indeed') return route==='/viewjob' && /^[\da-f]{10,32}$/i.test(address.searchParams.get('jk') || '');
  return Boolean(matchers[id]?.test(route));
}

function cleanListing(address, id) {
  if (id==='indeed') return address.origin+'/viewjob?jk='+address.searchParams.get('jk');
  if (id==='glassdoor') return address.origin+'/job-listing/jv?jl='+address.searchParams.get('jl');
  if (id==='riovagas') return address.origin+address.pathname.replace(/\/?$/,'/');
  return canonical(address.href);
}

function listingAddress(value) {
  let address=url(value);
  if (!address) return null;
  if (/^(?:www\.)?google\.(?:com|com\.br|pt|co\.uk)$/.test(address.hostname)) {
    if (address.pathname!=='/url') return null;
    address=url(address.searchParams.get('q') || address.searchParams.get('url'));
    if (!address) return null;
  }
  const id=sourceForUrl(address)?.id;
  if (id==='glassdoor' && /^\/partner\/jobListing\.htm$/i.test(address.pathname)) {
    const number=address.searchParams.get('jobListingId');
    if (/^\d+$/.test(number || '')) return new URL(address.origin+'/job-listing/jv?jl='+number);
  }
  if (id==='indeed' && ['\/rc/clk','\/pagead/clk'].includes(address.pathname)) {
    const key=address.searchParams.get('jk');
    if (/^[\da-f]{10,32}$/i.test(key || '')) return new URL(address.origin+'/viewjob?jk='+key);
  }
  return address;
}

function likelyTitle(title) {
  const heading=norm(title);
  if (senior.test(heading) || excluded.test(heading)) return false;
  const technical=relevant.test(heading) || /\b(ti|it|tecnologia|sistemas|informatica|dados|computacao|desenvolvimento)\b/.test(heading);
  return technical && (internship.test(heading) || junior.test(heading));
}

function personalizedListings(id,settings,user) {
  const radar=settings.radar;
  const slug=(value)=>searchText(value).replace(/[^a-z0-9 ]/g,'').replace(/ +/g,'-');
  const query=(origin,params)=>({url:origin+'?'+new URLSearchParams(params)});
  const term=discoveryTerms(radar,user);
  const label=(word,level)=>level==='Outro'?word:word+' '+level;
  const subjects=term.length && radar.levels.length?
    [...new Set([
      ...radar.levels.map((level)=>label(term[0],level)),
      ...term.map((word,index)=>label(word,radar.levels[index%radar.levels.length]))
    ])].slice(0,16):[];
  const locations=settings.modes.some((mode)=>mode!=='Remoto')?radar.locations:[];
  if (id==='superestagios') return radar.levels.includes('Estágio')?superEstagiosListings(locations,term):[];
  const places=[...locations,...(settings.modes.includes('Remoto')?radar.remoteLocations.map((place)=>place+' remoto'):[])];
  if (id==='linkedin' || id==='indeed') {
    const pairs=Array.from({length:Math.max(subjects.length,places.length)},(_,index)=>[subjects[index%subjects.length],places[index%places.length]]);
    return pairs.filter(([subject,place])=>subject && place).map(([subject,place])=>{
      const remote=place.endsWith(' remoto');
      const location=remote?place.slice(0,-7):place;
      return id==='linkedin'?query('https://www.linkedin.com/jobs/search/',{keywords:subject,location,f_TPR:'r2592000',...(remote?{f_WT:'2'}:{})}):
        query('https://br.indeed.com/jobs',{q:remote?subject+' remoto':subject,l:location,fromage:'30'});
    });
  }
  return subjects.map((subject)=>{
    if (id==='riovagas') return {...query('https://riovagas.com.br/',{s:subject,feed:'rss2'}),rss:true};
    if (id==='jobbol') return query('https://www.jobbol.com.br/pesquisa-vagas',{cargo:subject});
    if (id==='vagas') return {url:'https://www.vagas.com.br/vagas-de-'+slug(subject)};
    if (id==='empregos') return {url:'https://www.empregos.com.br/vagas/'+slug(subject)};
    if (id==='glassdoor') return query('https://www.glassdoor.com/Job/jobs.htm',{'sc.keyword':subject});
    if (id==='jooble') return {url:'https://br.jooble.org/vagas-de-emprego-'+slug(subject)};
    if (id==='infojobs') return {url:'https://www.infojobs.com.br/vagas-de-emprego-'+slug(subject)+'.aspx'};
    if (id==='solides') return {url:'https://vagas.solides.com.br/'};
    return null;
  }).filter(Boolean);
}

function publicListings(id, settings, user=profile) {
  if (settings.radar) return [...new Map(personalizedListings(id,settings,user).map((page)=>[page.url,page])).values()];
  const remote=settings.modes.includes('Remoto');
  const local=settings.modes.some((mode)=>mode!=='Remoto');
  const saoPaulo=settings.includeSaoPaulo!==false && settings.modes.includes('Híbrido');
  const international=settings.includeInternational!==false;
  const query=(origin,params)=>({url:origin+'?'+new URLSearchParams(params)});
  const listings=(...urls)=>urls.map((url)=>({url}));
  if (id==='riovagas') {
    return [
      {url:'https://riovagas.com.br/tag/tecnologia-da-informacao/feed/',rss:true},
      {url:'https://riovagas.com.br/?'+new URLSearchParams({s:'estágio desenvolvimento',feed:'rss2'}),rss:true}
    ];
  }
  if (id==='jobbol') {
    return [
      {url:'https://www.jobbol.com.br/pesquisa-vagas?'+new URLSearchParams({cargo:'desenvolvedor júnior'})},
      {url:'https://www.jobbol.com.br/pesquisa-vagas?'+new URLSearchParams({cargo:'estágio desenvolvimento'})},
      {url:'https://www.jobbol.com.br/areas/informatica-ti'}
    ];
  }
  if (id==='vagas') {
    return ['desenvolvedor-junior','estagio-ti','estagio-tecnologia'].map((keyword)=>({url:'https://www.vagas.com.br/vagas-de-'+keyword}));
  }
  if (id==='superestagios') {
    return superEstagiosListings([...(local?['Rio de Janeiro, RJ']:[]),...(saoPaulo?['São Paulo, SP']:[])],
      ['análise e desenvolvimento de sistemas','informática','sistemas de informação']);
  }
  if (id==='empregos') return listings('https://www.empregos.com.br/vagas/desenvolvedor-junior','https://www.empregos.com.br/vagas/estagio-informatica');
  if (id==='infojobs') return listings(
    'https://www.infojobs.com.br/vagas-de-emprego-desenvolvedor-em-rio-de-janeiro.aspx',
    ...(saoPaulo?['https://www.infojobs.com.br/vagas-de-emprego-desenvolvedor-em-sao-paulo.aspx']:[])
  );
  if (id==='solides') return listings('https://vagas.solides.com.br/vagas/area/tecnologia/todas');
  if (id==='glassdoor') return [
    query('https://www.glassdoor.com/Job/jobs.htm',{'sc.keyword':'estágio tecnologia',locT:'N',locId:'36'}),
    query('https://www.glassdoor.com/Job/jobs.htm',{'sc.keyword':'desenvolvedor júnior',locT:'N',locId:'36'}),
    ...(international?[query('https://www.glassdoor.com/Job/jobs.htm',{'sc.keyword':'software engineer intern'})]:[])
  ];
  if (id==='jooble') return listings(
    'https://br.jooble.org/vagas-de-emprego-desenvolvedor-junior/Rio-de-Janeiro%2C-RJ',
    ...(saoPaulo?['https://br.jooble.org/vagas-de-emprego-desenvolvedor-junior/S%C3%A3o-Paulo%2C-SP']:[]),
    ...(international?['https://pt.jooble.org/emprego-est%C3%A1gio-inform%C3%A1tica/Lisboa']:[])
  );
  const subjects=['Estágio Desenvolvimento','Desenvolvedor Júnior'];
  const overseas=[['pt','Portugal','Estágio desenvolvimento software'],['uk','United Kingdom','Junior Software Developer'],['ca','Canada','Software Engineer Intern'],['us','United States','Software Developer Intern']];
  if (id==='indeed') {
    const localQueries=subjects.flatMap((subject)=>[
      ...(local?[query('https://br.indeed.com/jobs',{q:subject,l:'Rio de Janeiro, RJ',fromage:'30'})]:[]),
      ...(saoPaulo?[query('https://br.indeed.com/jobs',{q:subject+' híbrido',l:'São Paulo, SP',fromage:'30'})]:[]),
      ...(remote?[query('https://br.indeed.com/jobs',{q:subject+' remoto',l:'Brasil',fromage:'30'})]:[])
    ]);
    if (international && local) {
      for (const [prefix,country,role] of overseas) {
        const host=prefix==='us'?'www.indeed.com':prefix+'.indeed.com';
        localQueries.push(query('https://'+host+'/jobs',{q:role,l:country,fromage:'30'}));
      }
    }
    if (international && remote) localQueries.push(query('https://www.indeed.com/jobs',{q:'Junior Software Developer worldwide remote',fromage:'30'}));
    return localQueries;
  }
  if (id==='linkedin') {
    const base='https://www.linkedin.com/jobs/search/';
    const search=(keywords,location,workplace)=>query(base,{keywords,location,f_TPR:'r2592000',...(workplace?{f_WT:workplace}:{})});
    const localQueries=subjects.flatMap((subject)=>[
      ...(local?[search(subject,'Rio de Janeiro, Brasil')]:[]),
      ...(saoPaulo?[search(subject,'São Paulo, Brasil','3')]:[]),
      ...(remote?[search(subject,'Brasil','2')]:[])
    ]);
    if (international && local) {
      localQueries.push(...overseas.map(([,country,role])=>search(role,country,settings.modes.includes('Presencial')?'':'3')));
    }
    if (international && remote) localQueries.push(search('Junior Software Developer Worldwide','Worldwide','2'));
    return localQueries;
  }
  return [];
}

async function listingResponse(page, id, fetcher) {
  const signal=AbortSignal.timeout(8000);
  const headers={accept:page.rss?'application/rss+xml, application/xml, text/xml':'text/html,application/xhtml+xml'};
  const canRetry=['jobbol','indeed'].includes(id);
  const first=await fetcher(page.url,{signal,headers}).catch((error)=>{
    if (!canRetry || signal.aborted) throw error;
    return null;
  });
  if (first && (!canRetry || ![408,502,503,504].includes(first.status) || first.headers.get('retry-after'))) return first;
  if (first?.body) await first.body.cancel().catch(()=>{});
  return fetcher(page.url,{signal,headers});
}

function httpFailure(status) {
  return Object.assign(new Error('A fonte retornou HTTP '+status),{status});
}

function listingFailure(message) {
  return Object.assign(new Error(message),{code:'LISTING_FORMAT'});
}

function sourceIssue(error) {
  const {status,code,name}=error;
  if (Number.isInteger(status)) return 'http-'+status;
  if (code==='SEARCH_RESTRICTED') return 'search-restricted';
  if (code==='SEARCH_BROWSER_UNAVAILABLE') return 'browser-unavailable';
  if (code==='LISTING_FORMAT') return 'format';
  if (name==='TimeoutError' || name==='AbortError' || ['ETIMEDOUT','UND_ERR_CONNECT_TIMEOUT'].includes(error.cause?.code)) return 'timeout';
  return 'network';
}

async function collectListings(page, id, fetcher, now, radar) {
  const response=await listingResponse(page,id,fetcher);
  if (!response.ok) throw httpFailure(response.status);
  const finalUrl=url(response.url || page.url);
  if (!finalUrl || sourceForUrl(finalUrl)?.id!==id) throw listingFailure('O portal redirecionou para fora da pesquisa.');
  if (/\/(?:login|authwall|checkpoint|captcha|sign-?in)(?:\/|$)/i.test(finalUrl.pathname)) {
    throw listingFailure('O portal não disponibilizou a lista pública.');
  }
  const html=await response.text();
  if (html.length>7*1024*1024) throw listingFailure('A página de pesquisa excedeu o tamanho previsto.');
  const $=load(html,page.rss?{xml:true}:{});
  const found=new Map();

  function add(address, title, publishedAt) {
    const parsed=url(address,finalUrl.href);
    if (!parsed || sourceForUrl(parsed)?.id!==id || !isListing(id,parsed)) return;
    const knownInternship=id==='superestagios' && !internship.test(norm(title));
    const subject=knownInternship?'Estágio em '+title:title;
    if (radar?!jobLevels(subject,knownInternship?'intern':'').some((level)=>radar.levels.includes(level)):!likelyTitle(subject)) return;
    if (publishedAt && !fresh(publishedAt,now)) return;
    const cleaned=cleanListing(parsed,id);
    if (cleaned && !found.has(cleaned)) found.set(cleaned,{url:cleaned,title:subject,publishedAt:publishedAt || undefined,...(id==='superestagios'?{type:'vacancy_type_internship'}:{})});
  }

  if (id==='solides') {
    // Public Next.js listing data contains labels and vacancy IDs even without HTML links.
    for (const script of $('script').get()) {
      const content=$(script).html() || '';
      if (!content.includes('redirectLink')) continue;
      for (const payload of content.matchAll(/self\.__next_f\.push\(\[1,("(?:\\.|[^"\\])*")\]\)/g)) {
        let data;
        try { data=JSON.parse(payload[1]); } catch { continue; }
        for (const record of data.matchAll(/"id":(\d+),"title":("(?:\\.|[^"\\])*")/g)) {
          let title;
          try { title=JSON.parse(record[2]); } catch { continue; }
          add('https://vagas.solides.com.br/vaga/'+record[1],title);
        }
      }
    }
  }
  if (page.rss) {
    const items=$('rss channel > item');
    if (!$('rss channel').length) throw listingFailure('Feed público não reconhecido.');
    items.each((_,entry)=>{
      const node=$(entry);
      add(node.children('link').text(),text(node.children('title').text()),text(node.children('pubDate').text()));
    });
  } else if (id==='indeed') {
    const links=$('a[data-jk], a[href*="/viewjob?jk="], a[href*="/rc/clk?jk="]');
    if (!links.length && !/nenhuma vaga|no jobs found|nao encontramos/.test(norm($('title').text()+' '+$('main').text().slice(0,400)))) {
      throw listingFailure('A lista pública do Indeed não está disponível.');
    }
    links.each((_,anchor)=>{
      const item=$(anchor);
      const linked=url(item.attr('href'),finalUrl.href);
      const key=item.attr('data-jk') || (linked && sourceForUrl(linked)?.id==='indeed'?linked.searchParams.get('jk'):'');
      const title=text(item.find('span[title]').attr('title') || item.text() || item.attr('aria-label'));
      if (/^[\da-f]{10,32}$/i.test(key || '')) add(finalUrl.origin+'/viewjob?jk='+key,title);
    });
  } else {
    if (/seguranca|sign in|access denied|acesso bloqueado|verifique se voce|captcha|just a moment|verify you are human/.test(norm($('title').text()))) {
      throw listingFailure('O portal não disponibilizou a lista pública.');
    }
    $('a[href]').each((_,anchor)=>{
      const item=$(anchor);
      const target=item.attr('href');
      if (!target || !isListing(id,url(target,finalUrl.href) || finalUrl)) return;
      const container=item.closest('article,li,.base-card');
      const anchorTitle=text(item.attr('title') || item.text());
      const cardTitle=text(item.find('h2,h3,h4').first().text() || container.find('h2,h3,h4').first().text());
      const callToAction=/^(?:ver|abrir|candidatar|apply|saiba mais|inscreva|quero)/.test(norm(anchorTitle));
      const title=(!callToAction && likelyTitle(anchorTitle)?anchorTitle:cardTitle) || (callToAction?'':anchorTitle);
      const submitted=id==='linkedin'?container.find('time[datetime]').first().attr('datetime'):undefined;
      add(target,title,submitted);
    });
  }
  return [...found.values()].slice(0,11);
}

async function firecrawl(fetcher, key, route, payload, timeout=12000) {
  const response=await fetcher('https://api.firecrawl.dev/v2/'+route,{
    method:payload?'POST':'GET',redirect:'error',
    headers:{'content-type':'application/json',...(key?{authorization:'Bearer '+key}:{})},
    body:payload?JSON.stringify(payload):undefined,signal:AbortSignal.timeout(timeout)
  });
  if (!response.ok) throw Object.assign(new Error('Firecrawl retornou HTTP '+response.status),{status:response.status});
  const result=await response.json();
  if (result.success===false) throw new Error('Pesquisa Firecrawl indisponível');
  return result;
}

function customWebQueries(settings,user,domains=[]) {
  const radar=settings.radar;
  const terms=discoveryTerms(radar,user);
  const quote=(value)=>'"'+value.replaceAll('"','')+'"';
  const levelTerms={Estágio:'(estágio OR internship)',Júnior:'(júnior OR junior)',Pleno:'(pleno OR "mid level")',
    Sênior:'(sênior OR senior)',Analista:'(analista OR analyst)',Trainee:'trainee','Jovem aprendiz':'aprendiz',Outro:'vaga'};
  const levels=radar.levels.map((level)=>levelTerms[level]).join(' OR ');
  const scopes=[];
  if (settings.modes.some((mode)=>mode!=='Remoto') && radar.locations.length) {
    scopes.push('('+radar.locations.map((location)=>quote(location.split(',')[0].trim())).join(' OR ')+')');
  }
  if (settings.modes.includes('Remoto') && radar.remoteLocations.length) scopes.push('(remoto OR remote OR worldwide)');
  const query=(keywords,scope=scopes.join(' OR '))=>'(vaga OR jobs OR careers) ('+levels+') ('+keywords.map(quote).join(' OR ')+')'+(scope?' ('+scope+')':'');
  const queries=[];
  for (const scope of scopes) queries.push({query:query(terms.slice(0,5),scope),country:'BR'});
  for (let i=0;i<terms.length;i+=4) queries.push({query:query(terms.slice(i,i+4)),country:'BR'});
  if (domains.length && terms.length) queries.push({query:query(terms.slice(0,6))+' ('+domains.map((id)=>'site:'+SEARCH_DOMAINS[id]).join(' OR ')+')',country:'BR'});
  const competencies=(user.skills || []).slice(0,3);
  if (competencies.length && terms.length) queries.push({query:query(terms.slice(0,4))+' ('+competencies.map(quote).join(' OR ')+')',country:'BR'});
  return queries;
}

function webQueries(settings, user, enabled) {
  if (settings.radar) return customWebQueries(settings,user,enabled.filter((id)=>SEARCH_DOMAINS[id]));
  const technical=skills.filter(([,pattern])=>pattern.test(norm(user.skills.join(' ')))).slice(0,4).map(([label])=>'"'+label+'"').join(' OR ') || 'JavaScript OR TypeScript';
  const domains=enabled.map((id)=>SEARCH_DOMAINS[id]).filter(Boolean).map((domain)=>'site:'+domain);
  const secondary=['superestagios','empregos','infojobs','solides','glassdoor','jooble']
    .filter((id)=>enabled.includes(id)).map((id)=>'site:'+SEARCH_DOMAINS[id]);
  const constraint=(items)=>items.length?' ('+items.join(' OR ')+')':'';
  const role='(estágio OR júnior) (desenvolvimento OR software OR "front-end" OR '+technical+')';
  const queries=[];
  if (settings.modes.some((mode)=>mode!=='Remoto')) {
    const locality=settings.includeSaoPaulo!==false && settings.modes.includes('Híbrido') ?
      '("Rio de Janeiro" OR "São Paulo híbrido")' : '"Rio de Janeiro"';
    queries.push({query:role+' '+locality+constraint(secondary.length?secondary:domains),country:'BR'});
    queries.push({query:role+' '+locality+' (carreiras OR vagas OR careers)',country:'BR'});
  }
  if (settings.modes.includes('Remoto')) {
    queries.push({query:role+' (remoto OR "remote Brazil") Brasil'+constraint(domains),country:'BR'});
  }
  if (settings.includeInternational!==false) {
    const remote=settings.modes.includes('Remoto');
    const local=settings.modes.some((mode)=>mode!=='Remoto');
    const outside=local&&remote?'(Portugal OR Canada OR United Kingdom OR global OR worldwide)':
      local?'(Portugal OR Canada OR United Kingdom OR United States OR Germany OR Spain)':'(global OR worldwide OR LATAM)';
    queries.push({query:'("software engineering intern" OR "junior software developer" OR "estágio em desenvolvimento") '+outside+' (job OR careers OR vaga) -site:linkedin.com/company',country:'US'});
  }
  return queries;
}

const googleSearchBase='https://www.google.com/search';

function googleSearchAddress({query,country}) {
  const language=country==='BR'?'pt-BR':'en';
  const params=new URLSearchParams({q:query,hl:language,gl:country.toLowerCase(),tbs:'qdr:m',oe:'UTF-8'});
  return googleSearchBase+'?'+params;
}

async function googleSearch(query,fetcher,renderPage,deadline) {
  const address=googleSearchAddress(query);
  const language=query.country==='BR'?'pt-BR':'en';
  const response=await fetcher(address,{
    redirect:'manual',headers:{accept:'text/html','accept-language':language},signal:AbortSignal.timeout(7000)
  });
  const restricted=()=>Object.assign(new Error('O Google pediu uma verificação de acesso'),{code:'SEARCH_RESTRICTED'});
  const requiresUser=(address)=>{
    const target=url(address,googleSearchBase);
    return target && (target.hostname==='consent.google.com' || /^\/sorry(?:\/|$)/.test(target.pathname));
  };
  if (response.status>=300 && response.status<400 && requiresUser(response.headers.get('location'))) throw restricted();
  if (!response.ok) throw httpFailure(response.status);
  let $=load(await response.text(),{scriptingEnabled:false});
  const challenge=()=> $('form#captcha-form, form[action*="/sorry/"], form[action*="consent.google.com"]').length ||
    /unusual traffic|trafego incomum|before you continue to google|antes de continuar para o google/.test(norm($('title').text()));
  const requiresBrowser=()=> $('meta[http-equiv="refresh"][content*="/httpservice/retry/enablejs"]').length;
  if (challenge()) throw restricted();
  if (requiresBrowser()) {
    if (!renderPage) throw restricted();
    const page=await renderPage(address,deadline);
    if (deadline.aborted) throw deadline.reason;
    if (!page) throw Object.assign(new Error('O navegador interno não carregou a pesquisa'),{code:'SEARCH_BROWSER_UNAVAILABLE'});
    if (requiresUser(page.url)) throw restricted();
    $=load(page.html,{scriptingEnabled:false});
    if (challenge() || (requiresBrowser() && !$('a[href] h3').length)) throw restricted();
  }
  const organic=$('a[href]:has(h3)').filter((_,anchor)=>!$(anchor).closest('#tads,#bottomads,[data-text-ad]').length);
  const records=organic.map((_,anchor)=>{
    const link=$(anchor);
    const target=listingAddress(url(link.attr('href'),googleSearchBase)?.href);
    const title=text(link.find('h3').first().text());
    if (!target || !title || /(?:^|\.)(?:google\.(?:com|com\.br)|googleadservices\.com|doubleclick\.net)$/.test(target.hostname)) return null;
    return {url:target.href,title};
  }).get();
  if (!records.length && !organic.length &&
      !/nenhum resultado|nao encontrou nenhum documento|did not match any documents|no results found/.test(norm($('body').text()))) {
    throw listingFailure('O Google retornou uma página de busca sem resultados reconhecíveis');
  }
  return records.slice(0,10);
}

async function alexandria(fetcher,key,settings) {
  const config={
    prompt:'Use a fonte de vagas Alexandria disponível e retorne até 15 URLs originais de vagas com candidatura em aberto e data de publicação dentro dos últimos 30 dias. Procure estágio ou júnior em desenvolvimento web, front-end, back-end, full-stack, software e IA aplicada compatível com início de carreira. Modalidades habilitadas: '+settings.modes.join(', ')+'. Híbrido e presencial somente na cidade do Rio de Janeiro/RJ. Remoto deve aceitar candidatos no Brasil. Retorne links de vagas individuais publicados pelo empregador ou seu ATS, e ignore anúncios sênior, pleno e expirados.',
    effort:'low',maxCredits:100,exchange:{enabled:true,maxCalls:3,onTermsRequired:'skip'},
    schema:{type:'object',properties:{jobs:{type:'array',items:{type:'object',properties:{url:{type:'string'},title:{type:'string'}},required:['url']}}},required:['jobs']}
  };
  const started=await firecrawl(fetcher,key,'agent',config);
  if (!started.id || !/^[a-z0-9-]+$/i.test(started.id)) throw new Error('Alexandria indisponível');
  for (let attempt=0;attempt<22;attempt++) {
    await new Promise((resolve)=>setTimeout(resolve,5000));
    const status=await firecrawl(fetcher,key,'agent/'+started.id,null,15000);
    if (status.status==='completed') return array(status.data?.jobs);
    if (['failed','cancelled'].includes(status.status)) break;
  }
  throw new Error('Alexandria não concluiu a busca');
}

async function inspect(candidate, user, scrapeFallback, fetcher, now, settings, remaining=1) {
  let original;
  try { original=await fetchPage(fetcher,candidate.url); } catch (error) { original={kind:'unverified',issue:sourceIssue(error)}; }
  if (original.kind==='closed') return original;
  if (original.kind==='page') {
    const result=parsePage(original.html,original.url,candidate,user,now,settings);
    if (result.kind==='original' && remaining) return inspect({...candidate,url:result.url},user,scrapeFallback,fetcher,now,settings,remaining-1);
    if (result.kind!=='unverified') return result;
    original=result;
  }
  if (['http-401','http-403','http-429','restricted'].includes(original.issue)) return original;
  const result=await scrapeFallback(candidate.url);
  const scrapedUrl=result?.data?.metadata?.sourceURL || candidate.url;
  const html=result?.data?.rawHtml;
  if (!html) return original;
  const parsed=parsePage(html,scrapedUrl,candidate,user,now,settings);
  if (parsed.kind==='original' && remaining) return inspect({...candidate,url:parsed.url},user,scrapeFallback,fetcher,now,settings,remaining-1);
  return parsed;
}

async function scan({settings,user,key='',fetcher,previous=[],importUrl,renderGooglePage,now=Date.now(),onProgress=()=>{}}) {
  const configured=Array.isArray(settings.sourceIds)?settings.sourceIds:settings.gupy?['gupy']:[];
  const enabled=JOB_SOURCES.filter((source)=>source.searchable!==false && configured.includes(source.id)).map((source)=>source.id);
  const reads=[];
  const health={};
  const issues={};
  const limitedHosts=new Set();
  const sourceCounts={};
  const groups=[];
  const pending=[];
  const active=new Set();
  const requestCounts=new Map();
  const requests=new Map();
  const results=[];
  const earlyCounts=new Map();
  const extended=key&&settings.alexandria&&!settings.radar;
  const discoveryDeadline=AbortSignal.timeout(extended?130000:22000);
  const scanDeadline=AbortSignal.timeout(extended?150000:36000);
  const fetchWithin=(deadline)=>(address,options={})=>fetcher(address,{
    ...options,signal:options.signal?AbortSignal.any([deadline,options.signal]):deadline
  });
  const discover=fetchWithin(discoveryDeadline);
  function respectRestrictions(request) {
    const refused=new Map();
    return async (address,options)=>{
      const host=new URL(address).hostname;
      if (limitedHosts.has(host)) throw httpFailure(429);
      if (refused.has(host)) throw httpFailure(refused.get(host));
      const response=await request(address,options);
      if (response.status===429) limitedHosts.add(host);
      if ([401,403].includes(response.status)) refused.set(host,response.status);
      return response;
    };
  }
  const discoverListings=respectRestrictions(discover);
  const verify=fetchWithin(scanDeadline);
  const verifyListing=respectRestrictions(verify);
  let googleRestriction;
  let providerLimited=0;
  let scrapeBudget=key ? 8 : 2;
  let scheduled=0;
  let checked=0;
  let early=0;

  const cached=new Map(previous.filter((job)=>Date.parse(job.verifiedAt)>now-60*60*1000 &&
    fresh(job.publishedAt,now) && !expired(job.validThrough,now)).map((job)=>[canonical(job.sourceUrl),job]));

  function requestFirecrawl(route,payload,transport=discover) {
    return firecrawl(transport,key,route,payload).catch((error)=>{
      if ([401,402,403,429].includes(error.status)) {
        providerLimited=error.status;
      }
      throw error;
    });
  }

  async function scrapeFallback(address) {
    if (!settings.firecrawl || providerLimited || scrapeBudget<=0 || scanDeadline.aborted) return null;
    scrapeBudget--;
    return requestFirecrawl('scrape',{url:address,formats:['rawHtml'],maxAge:0,timeout:7500},verify).catch(()=>null);
  }

  if (importUrl) {
    const address=listingAddress(importUrl);
    const source=address && sourceForUrl(address);
    if (!address || (source ? source.searchable===false || !isListing(source.id,address) : !employerListing(address))) return {kind:'unverified'};
    const original=cleanListing(address,source?.id);
    const result=await inspect({url:original},user,scrapeFallback,verifyListing,now,{...settings,sourceIds:source?[...new Set([...enabled,source.id])]:enabled});
    if (result.kind==='verified' && !coverageAllows(result.job,settings)) return {kind:'filtered'};
    return result;
  }

  async function inspectCandidate(candidate) {
    let result;
    try {
      const saved=!settings.radar && cached.get(canonical(candidate.url));
      result=saved ? {kind:'verified',job:saved} : await inspect(candidate,user,scrapeFallback,verifyListing,now,{...settings,sourceIds:enabled});
    } catch {
      result={kind:'unverified'};
    }
    checked++;
    results.push({candidate,result});
    onProgress({checked,queued:scheduled,job:result.kind==='verified'&&coverageAllows(result.job,settings)?result.job:null});
  }

  function pump() {
    if (scanDeadline.aborted) {
      pending.splice(0).forEach((candidate)=>results.push({candidate,result:{kind:'unverified',issue:'timeout'}}));
      return;
    }
    while (active.size<10) {
      const index=pending.findIndex((candidate)=>(requestCounts.get(candidate.origin)||0)<3);
      if (index<0) return;
      const [candidate]=pending.splice(index,1);
      requestCounts.set(candidate.origin,(requestCounts.get(candidate.origin)||0)+1);
      const task=inspectCandidate(candidate).catch(()=>{}).finally(()=>{
        requestCounts.set(candidate.origin,requestCounts.get(candidate.origin)-1);
        active.delete(task);
        pump();
      });
      active.add(task);
    }
  }

  function enqueue(candidate, earlyOnly=false) {
    if (scanDeadline.aborted) return;
    const submitted=listingAddress(candidate.url);
    if (!submitted) return;
    const source=sourceForUrl(submitted);
    if (source && (!enabled.includes(source.id) || !isListing(source.id,submitted))) return;
    const candidateUrl=cleanListing(submitted,source?.id);
    if (!candidateUrl || !settings.radar && (senior.test(norm(candidate.title)) || excluded.test(norm(candidate.title)))) return;
    const existing=requests.get(candidateUrl);
    if (existing) {
      if (candidate.provider) existing.providers.add(candidate.provider);
      for (const field of ['publishedAt','validThrough','workplaceType','city','state','type','company']) {
        if (!existing[field] && candidate[field]) existing[field]=candidate[field];
      }
      return;
    }
    if (scheduled>=100) return;
    if (!candidate.workplaceType && !candidate.type && !likelyTitle(candidate.title) &&
        !/job|vaga|careers|career|recruit|trabalhe|oportunidade|apply/i.test(submitted.pathname)) return;
    if (earlyOnly) {
      const bucket=source?.id || submitted.hostname;
      const count=earlyCounts.get(bucket) || 0;
      if (early>=48 || count>=7) return;
      earlyCounts.set(bucket,count+1);
      early++;
    }
    const entry={...candidate,url:candidateUrl,origin:submitted.hostname,sourceId:source?.id,
      providers:new Set(candidate.provider?[candidate.provider]:[])};
    requests.set(candidateUrl,entry);
    scheduled++;
    pending.push(entry);
    pump();
  }

  function track(id,work) {
    const task=work.then((records)=>{
      const successes=records.filter((record)=>!record.error);
      const problems=[...new Set(records.filter((record)=>record.error).map((record)=>sourceIssue(record.error)))];
      if (problems.length) issues[id]=[...new Set([...(issues[id] || []),...problems])];
      const jobs=interleave(successes.map((record)=>record.value));
      health[id]=successes.length===0?(problems.length===1 && problems[0]==='http-429'?'limited':'error'):
        successes.length===records.length?'ok':'partial';
      groups.push(jobs);
      return jobs;
    });
    reads.push(task);
  }

  function streamRead(work,provider) {
    return async (item)=>{
      const entries=(await work(item)).map((candidate)=>provider?{...candidate,provider}:candidate);
      entries.slice(0,3).forEach((candidate)=>enqueue(candidate,true));
      return entries;
    };
  }

  if (enabled.includes('gupy')) {
    track('gupy',mapPool(gupyFeeds(settings,user),6,streamRead((feed)=>gupy(feed,settings,user,discoverListings,now))));
  }
  for (const id of enabled.filter((item)=>item!=='gupy')) {
    const pages=publicListings(id,settings,user);
    const concurrency=['linkedin','indeed','jobbol','glassdoor','jooble','riovagas'].includes(id)?1:2;
    if (pages.length) track(id,mapPool(pages,concurrency,streamRead((page)=>collectListings(page,id,discoverListings,now,settings.radar))));
  }
  if (settings.firecrawl) {
    const providerSearch=streamRead(async ({query,country})=>{
      if (providerLimited) throw httpFailure(providerLimited);
      const result=await requestFirecrawl('search',{query,limit:key?12:10,country,tbs:'qdr:m'});
      if (!Array.isArray(result.data?.web)) throw listingFailure('Firecrawl retornou dados incompletos');
      return result.data.web.map(({url,title})=>({url,title}));
    },'firecrawl');
    track('firecrawl',mapPool(webQueries(settings,user,enabled).slice(0,7),2,providerSearch));
    if (extended) track('alexandria',mapPool([null],1,streamRead(()=>alexandria(discover,key,settings),'alexandria')));
  }
  const googleQueries=settings.googleSearch!==false?webQueries(settings,user,[]).slice(0,4):[];
  if (googleQueries.length) {
    const searchGoogle=streamRead(async (query)=>{
      if (googleRestriction) throw googleRestriction;
      try { return await googleSearch(query,discover,renderGooglePage,discoveryDeadline); }
      catch (error) {
        if (error.code==='SEARCH_RESTRICTED' || [401,403,429].includes(error.status)) googleRestriction=error;
        throw error;
      }
    },'google');
    track('google',mapPool(googleQueries,1,searchGoogle));
  }

  await Promise.all(reads);
  for (const candidate of interleave(groups)) enqueue(candidate);
  for (const job of previous.filter((item)=>fresh(item.publishedAt,now) && !expired(item.validThrough,now) && coverageAllows(item,settings)).slice(0,16)) {
    enqueue({url:job.sourceUrl,title:job.title,company:job.company,publishedAt:job.publishedAt,...job.sourceMeta});
  }
  pump();
  while (active.size) await Promise.race(active);

  const jobs=[], seen=new Set(), closedUrls=[];
  const priority=(entry)=>['Gupy','Site de carreiras'].includes(entry.result.job?.channel)?0:1;
  for (const {candidate,result} of results.sort((a,b)=>priority(a)-priority(b))) {
    if (result.kind==='closed') closedUrls.push(candidate.url);
    if (result.kind!=='verified' || !coverageAllows(result.job,settings)) continue;
    const job=result.job;
    const source=job.sourceMeta?.sourceId;
    if (source && ['error','limited'].includes(health[source])) health[source]='partial';
    const identity=fingerprints(job);
    if (identity.some((entry)=>seen.has(entry))) continue;
    for (const entry of identity) seen.add(entry);
    jobs.push(job);
    for (const label of [source || 'employer',...candidate.providers]) {
      const counts=sourceCounts[label] ||= {reviewed:0,confirmed:0};
      counts.matched=(counts.matched || 0)+1;
    }
  }
  for (const {candidate,result} of results) {
    for (const source of [candidate.sourceId,...candidate.providers].filter(Boolean)) {
      const counts=sourceCounts[source] ||= {reviewed:0,confirmed:0};
      counts.reviewed++;
      if (['verified','filtered','closed'].includes(result.kind)) counts.confirmed++;
      if (result.kind==='unverified') issues[source]=[...new Set([...(issues[source] || []),result.issue || 'unverified'])];
    }
  }
  for (const [source,counts] of Object.entries(sourceCounts)) {
    if (health[source]==='ok' && counts.reviewed>counts.confirmed) health[source]='partial';
  }
  const checkedResults=results.filter(({result})=>['verified','filtered','closed'].includes(result.kind)).length;
  const successful=Object.values(health).some((status)=>status==='ok'||status==='partial');
  const listed=results.some(({result})=>result.kind!=='unverified');
  return {
    jobs:jobs.sort((a,b)=>b.score-a.score||Date.parse(b.publishedAt)-Date.parse(a.publishedAt)),
    closedUrls,
    sources:health,
    sourceIssues:issues,
    sourceCounts,
    googleSearchUrl:googleQueries.length?googleSearchAddress(googleQueries[0]):null,
    totals:{reviewed:results.length,confirmed:checkedResults,matched:jobs.length},
    blocked:(!successful&&!jobs.length) || (!!results.length && !listed),
    partial:Object.values(health).some((status)=>status!=='ok') || results.some(({result})=>result.kind==='unverified')
  };
}

module.exports={scan,publicFetch,parsePage,coverageAllows,collectListings,publicListings,canonical,url,fingerprints,profile,MODES,fresh,expired,nextDaily,localDate,manualJobDetails};
