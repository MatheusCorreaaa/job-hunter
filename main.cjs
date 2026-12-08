'use strict';

const {app,BrowserWindow,WebContentsView,Tray,Menu,Notification,dialog,ipcMain,session,nativeImage,nativeTheme,safeStorage,clipboard,shell,powerMonitor,utilityProcess}=require('electron');
const {DAY,url,fingerprints,profile,MODES,coverageAllows,fresh,expired,localDate,manualJobDetails,museJobToJob,careerTerms,fitRadar}=require('./job-model.cjs');
const {readFileSync,writeFileSync,renameSync,existsSync,statSync,mkdirSync}=require('node:fs');
const path=require('node:path');
const {pathToFileURL}=require('node:url');
const {isDeepStrictEqual}=require('node:util');
const {readConfig,encryptedStorage,createAccountService}=require('./account.cjs');
const {snapshot:syncSnapshot,hasLocalHistory,importHistory,reconcile}=require('./account-sync.cjs');
const {createUpdates}=require('./updates.cjs');

const JOB_SOURCES=require('./src/sources.js');
const {APPLICATION_STATES,clean,activeApplication,applicationEntry,saveManualApplication,dueSlot,todaySlots,nextScheduledScan,radarPreferences}=require('./src/workflow.js');
const SOURCE_IDS=JOB_SOURCES.filter((source)=>source.searchable!==false).map((source)=>source.id);
const THEMES=['system','light','dark'];
const SOURCE_CATALOGUE_VERSION=2;
const BASE_SOURCE_IDS=['gupy','jobbol','linkedin','indeed','riovagas','vagas'];
const HOUR=3600000;
const WINDOWS_APP_ID='br.jobhunter.radar';
const ASSETS=path.join(__dirname,'src','assets');
const WINDOWS_ICON=path.join(ASSETS,'app-icon.ico');
const testDataDir=process.env.JOB_HUNTER_TEST_DATA_DIR;
if (testDataDir) app.setPath('userData',testDataDir);
if (process.platform==='win32') app.setAppUserModelId(WINDOWS_APP_ID);

const defaultSettings={auto:true,notifications:true,modes:MODES,theme:'system',sourceIds:SOURCE_IDS,sourceCatalogueVersion:SOURCE_CATALOGUE_VERSION,includeSaoPaulo:true,includeInternational:true,googleSearch:true,firecrawl:true,alexandria:false};
const blankStatus={lastRun:null,lastSuccess:null,nextRun:null,failures:0,firstFailure:null,persistentAlert:false,lastScheduledSlot:null,scheduledRuns:[],sources:{},sourceIssues:{},sourceCounts:{},totals:null,googleSearchUrl:null};
const initial={demo:true,jobs:[],saved:['demo-1'],applications:{},manualApplications:[],alerts:[],seen:[],dismissed:[],profile,settings:defaultSettings,status:blankStatus,resumePath:'',encryptedKey:''};
const homePage=path.join(__dirname,'src','index.html');
const localPage=pathToFileURL(homePage).href;
let data;
let statePath;
let window;
let tray;
let browser;
let browserState={open:false,url:'',canGoBack:false,failed:false};
let portalSession;
let running=false;
let importing=false;
let quitting=false;
let timer;
let searchProgress=null;
let radarWorker;
let accountService;
let account=null;
let accountBusy=false;
let legacyData;
let syncStatus='idle';
let syncTimer;
let syncInterval;
let syncTask;
let musePull;
let museStatus=null;
let activeRequests=0;
let updates;
const nativeAlerts=new Set();

function readState(filename=statePath,fallback=initial) {
  try {
    const stored=JSON.parse(readFileSync(filename,'utf8'));
    const settings={...defaultSettings,...stored.settings};
    if (!Array.isArray(stored.settings?.sourceIds)) {
      settings.sourceIds=SOURCE_IDS.filter((id)=>id!=='gupy' || stored.settings?.gupy!==false);
      settings.firecrawl=true;
    }
    if (stored.settings?.sourceCatalogueVersion!==SOURCE_CATALOGUE_VERSION) {
      const newSources=SOURCE_IDS.filter((id)=>!BASE_SOURCE_IDS.includes(id));
      settings.sourceIds=[...new Set([...settings.sourceIds,...newSources])];
      settings.sourceCatalogueVersion=SOURCE_CATALOGUE_VERSION;
    }
    const sourceIds=settings.sourceIds.filter((id)=>SOURCE_IDS.includes(id));
    settings.sourceIds=sourceIds.length || settings.googleSearch || settings.firecrawl?sourceIds:SOURCE_IDS;
    if (!THEMES.includes(settings.theme)) settings.theme='system';
    if (settings.radar) settings.radar=radarPreferences(settings.radar);
    const status={...blankStatus,...stored.status};
    if (!Array.isArray(stored.status?.scheduledRuns)) {
      status.scheduledRuns=[];
      status.lastScheduledSlot=null;
    }
    const manualApplications=Array.isArray(stored.manualApplications)?stored.manualApplications:[];
    return {...fallback,...stored,dismissed:Array.isArray(stored.dismissed)?stored.dismissed:[],profile:{...fallback.profile,...stored.profile},settings,status,manualApplications};
  } catch(error) {
    if (error.code!=='ENOENT') {
      try { renameSync(filename,filename+'.invalid-'+Date.now()); } catch {}
    }
    return structuredClone(fallback);
  }
}

function save() {
  const next=statePath+'.tmp';
  writeFileSync(next,JSON.stringify(data),{mode:0o600});
  renameSync(next,statePath);
}

function apiKey() {
  if (process.env.FIRECRAWL_API_KEY?.trim()) return process.env.FIRECRAWL_API_KEY.trim();
  if (!data.encryptedKey) return '';
  try { return safeStorage.decryptString(Buffer.from(data.encryptedKey,'base64')); }
  catch { return ''; }
}

function state() {
  const slots=todaySlots(localDate(Date.now()));
  const scheduledRuns=slots.map((slot)=>({slot,run:data.status.scheduledRuns.find((entry)=>entry.slot===slot) ?? null}));
  const dismissed=new Set(data.dismissed);
  return {
    version:app.getVersion(),demo:data.demo,jobs:data.jobs,saved:data.saved,applications:data.applications,alerts:data.alerts,
    manualApplications:data.manualApplications.map((entry)=>manualJobDetails(entry,data.profile)),profile:data.profile,settings:data.settings,
    hiddenJobIds:[...data.dismissed.filter((key)=>key.startsWith('demo-')),
      ...(dismissed.size?data.jobs.filter((job)=>fingerprints(job).some((key)=>dismissed.has(key))).map((job)=>job.id):[])],
    status:{running,lastRun:data.status.lastRun,nextRun:data.status.nextRun,scheduledRuns,sources:data.status.sources,sourceIssues:data.status.sourceIssues,sourceCounts:data.status.sourceCounts,totals:data.status.totals,progress:searchProgress,muse:museStatus,googleSearchUrl:data.status.googleSearchUrl}
  };
}

function visibleWindow() {
  return window && !window.isDestroyed() && window.isVisible() && !window.isMinimized();
}

function publish(snapshot) {
  if (visibleWindow()) window.webContents.send('hunter:state',snapshot || state());
}

function commit() {
  save();
  scheduleSync();
  const snapshot=state();
  publish(snapshot);
  if (tray) tray.setToolTip(data.demo?'Job Hunter · Demonstração':running?'Job Hunter · Buscando vagas':'Job Hunter');
  return snapshot;
}

function nextRun(now=Date.now()) {
  if ((accountService && !account) || data.demo || !data.settings.auto) return null;
  return nextScheduledScan(localDate(now),now,data.status.lastScheduledSlot);
}

function arm() {
  clearTimeout(timer);
  const scheduled=nextRun();
  data.status.nextRun=scheduled;
  if (scheduled && !running) {
    timer=setTimeout(()=>void run(true),Math.max(0,scheduled-Date.now()));
  }
}

function alertUser(title, copy, type, ids=[]) {
  data.alerts=[{title,copy,type,ids,at:Date.now(),read:false},...data.alerts].slice(0,150);
  return {title,copy,route:type==='failure'?'sources':'radar'};
}

function displayAlert(entry) {
  if (!data.settings.notifications || !Notification.isSupported()) return;
  const notification=new Notification({title:entry.title,body:entry.copy,icon:appIcon()});
  notification.on('click',()=>{
    showWindow();
    window.webContents.send('hunter:route',entry.route);
  });
  notification.once('close',()=>nativeAlerts.delete(notification));
  notification.once('failed',()=>nativeAlerts.delete(notification));
  nativeAlerts.add(notification);
  try { notification.show(); } catch { nativeAlerts.delete(notification); }
}

function newJobsAlert(jobs,now=Date.now()) {
  const ids=new Set(jobs.map((job)=>job.id));
  const found=data.jobs.filter((job)=>ids.has(job.id) && !activeApplication(data.applications[job.id]) &&
    fresh(job.publishedAt,now) && !expired(job.validThrough,now)).sort((a,b)=>b.score-a.score);
  if (!found.length) return null;
  const top=found.slice(0,3).map((job)=>job.company+' · '+job.title+' ('+job.score+'%)').join('\n');
  return alertUser(found.length+(found.length===1?' nova vaga qualificada':' novas vagas qualificadas'),top,'jobs',found.map((job)=>job.id));
}

function mergeJobs(result,now=Date.now()) {
  const history=new Set(data.seen);
  const dismissed=new Set(data.dismissed);
  const jobs=[...data.jobs];
  const freshJobs=[];
  const jobKeys=jobs.map(fingerprints);
  const indexes=new Map();
  const discovered=new Set();
  const closedUrls=new Set(result.closedUrls);

  function indexJob(index,keys) {
    for (const key of keys) {
      if (!indexes.has(key)) indexes.set(key,new Set());
      indexes.get(key).add(index);
    }
  }

  jobKeys.forEach((keys,index)=>indexJob(index,keys));
  for (const job of result.jobs) {
    const keys=fingerprints(job);
    if (keys.some((key)=>dismissed.has(key))) continue;
    let existing=jobs.length;
    for (const key of keys) {
      for (const index of indexes.get(key) || []) existing=Math.min(existing,index);
    }
    if (existing<jobs.length && job.channel==='Muse' && jobs[existing].channel!=='Muse') {
      for (const key of keys) history.add(key);
      continue;
    }
    for (const key of keys) {
      discovered.add(key);
    }
    if (existing<jobs.length) {
      for (const key of jobKeys[existing]) indexes.get(key).delete(existing);
      jobs[existing]={...job,id:jobs[existing].id};
    } else {
      jobs.push(job);
      if (!keys.some((key)=>history.has(key))) freshJobs.push(job);
    }
    jobKeys[existing]=keys;
    indexJob(existing,keys);
    for (const key of keys) history.add(key);
  }
  data.seen=[...history];
  const saved=new Set(data.saved);
  data.jobs=jobs.flatMap((job,index)=>{
    const closed=closedUrls.has(job.sourceUrl) && !jobKeys[index].some((key)=>discovered.has(key));
    if (!saved.has(job.id) && !activeApplication(data.applications[job.id]) &&
      (closed || !fresh(job.publishedAt,now) || expired(job.validThrough,now))) return [];
    return [closed?{...job,validThrough:new Date(now-1000).toISOString()}:job];
  });
  return freshJobs;
}

function scanInWorker(options,onProgress) {
  return new Promise((resolve,reject)=>{
    const worker=utilityProcess.fork(path.join(__dirname,'scan-worker.cjs'),[],{serviceName:'Job Hunter · Radar'});
    const googlePage=googlePageReader();
    radarWorker=worker;
    const interrupted=()=>reject(new Error('A busca foi interrompida.'));
    worker.once('spawn',()=>worker.postMessage(options));
    worker.on('message',({progress,result,error,google})=>{
      if (progress) { onProgress(progress); return; }
      if (google) {
        void googlePage.read(google.address).then((page)=>{
          if (radarWorker===worker) worker.postMessage({google:{id:google.id,page}});
        }).catch(()=>{});
        return;
      }
      if (error) interrupted();
      else resolve(result);
      worker.kill();
    });
    worker.once('error',interrupted);
    worker.once('exit',()=>{
      googlePage.close();
      if (radarWorker===worker) radarWorker=null;
      interrupted();
    });
  });
}

function googlePageReader() {
  let searchWindow;

  function close() {
    if (searchWindow && !searchWindow.isDestroyed()) searchWindow.destroy();
    searchWindow=null;
  }

  return {
    close,
    async read(address) {
      const target=url(address);
      if (!target || target.hostname!=='www.google.com' || target.pathname!=='/search') return null;
      const timeout=setTimeout(close,6500);
      try {
        if (!searchWindow) {
          const isolated=session.fromPartition('jobhunter-google-search');
          isolated.setPermissionRequestHandler((_contents,_permission,callback)=>callback(false));
          isolated.setPermissionCheckHandler(()=>false);
          // Searches only need rendered public results. Ignore download requests in this session.
          isolated.removeListener('will-download',denyGoogleDownload);
          isolated.on('will-download',denyGoogleDownload);
          searchWindow=new BrowserWindow({show:false,webPreferences:{session:isolated,sandbox:true,
            contextIsolation:true,nodeIntegration:false,backgroundThrottling:false}});
          const contents=searchWindow.webContents;
          contents.setWindowOpenHandler(()=>({action:'deny'}));
          for (const topic of ['will-navigate','will-redirect','will-frame-navigate']) {
            contents.on(topic,(event,details)=>{
              const next=url(typeof details==='string'?details:details.url);
              if (!next || !['www.google.com','consent.google.com'].includes(next.hostname)) event.preventDefault();
            });
          }
        }
        const contents=searchWindow.webContents;
        await contents.loadURL(target.href);
        const html=await contents.executeJavaScript(`(() => {
          const root=document.documentElement.cloneNode(true);
          root.querySelectorAll('script,style').forEach(node=>node.remove());
          return root.outerHTML.slice(0,1500000);
        })()`);
        return {url:contents.getURL(),html};
      } catch {
        close();
        return null;
      } finally {
        clearTimeout(timeout);
      }
    }
  };
}

function denyGoogleDownload(event) {
  event.preventDefault();
}

async function run(scheduled=false) {
  if (running || importing || accountBusy || (accountService && !account) || data.demo) return;
  const began=Date.now();
  const pending=data.settings.auto?dueSlot(localDate(began),began):null;
  const slot=pending>(data.status.lastScheduledSlot || 0)?pending:null;
  if (scheduled && !slot) {
    arm();
    publish();
    return;
  }
  running=true;
  searchProgress={checked:0,queued:0};
  clearTimeout(timer);
  publish();
  const muse=pullMuseJobs(account);
  const settings={...data.settings,modes:[...data.settings.modes]};
  const user={...data.profile};
  const key=apiKey();
  let result;
  const discoveredJobs=new Map();
  const pendingJobs=[];
  let progressTimer;

  function mergePendingJobs() {
    if (!pendingJobs.length) return false;
    const jobs=pendingJobs.splice(0).filter((job)=>coverageAllows(job,data.settings));
    if (!jobs.length) return false;
    for (const job of mergeJobs({jobs,closedUrls:[]})) {
      if (!activeApplication(data.applications[job.id])) discoveredJobs.set(job.id,job);
    }
    return true;
  }

  function showProgress() {
    progressTimer=null;
    if (data.demo || !visibleWindow()) return;
    if (mergePendingJobs()) publish();
    else window.webContents.send('hunter:progress',searchProgress);
  }

  function onProgress(progress) {
    if (data.demo) return;
    searchProgress={checked:progress.checked,queued:progress.queued};
    if (progress.job) pendingJobs.push(progress.job);
    if (!progressTimer && visibleWindow()) progressTimer=setTimeout(showProgress,600);
  }
  const previous=data.jobs.filter((job)=>job.channel!=='Muse' && fresh(job.publishedAt,began) && !expired(job.validThrough,began));
  try { result=await scanInWorker({settings,user,key,previous,now:began},onProgress); }
  catch { result={jobs:[],closedUrls:[],blocked:true,partial:true}; }
  await muse;
  clearTimeout(progressTimer);
  if (quitting) return;
  const stamp=Date.now();
  searchProgress=null;
  const notifications=[];
  if (data.demo) {
    running=false;
    arm();
    commit();
    return;
  }
  mergePendingJobs();
  if (slot) {
    data.status.lastScheduledSlot=slot;
    data.status.scheduledRuns=[{slot,completedAt:stamp,blocked:result.blocked},...data.status.scheduledRuns].slice(0,9);
  }
  data.status.lastRun=stamp;
  data.status.sources=result.sources || {};
  data.status.sourceIssues=result.sourceIssues || {};
  data.status.sourceCounts=result.sourceCounts || {};
  data.status.googleSearchUrl=result.googleSearchUrl || null;
  data.status.totals=result.totals || null;
  for (const job of mergeJobs({...result,jobs:result.jobs.filter((item)=>coverageAllows(item,data.settings))})) {
    discoveredJobs.set(job.id,job);
  }
  const found=newJobsAlert([...discoveredJobs.values()],stamp);
  if (found) notifications.push(found);
  if (result.blocked) {
    data.status.failures++;
    data.status.firstFailure ||= stamp;
    if (data.status.failures>=3 && stamp-data.status.firstFailure>=24*HOUR && !data.status.persistentAlert) {
      data.status.persistentAlert=true;
      notifications.push(alertUser('Busca interrompida','As fontes configuradas seguem indisponíveis ou as páginas não puderam ser verificadas. Veja Fontes e contas.','failure'));
    }
  } else {
    data.status.lastSuccess=stamp;
    data.status.failures=0;
    data.status.firstFailure=null;
    data.status.persistentAlert=false;
  }
  running=false;
  arm();
  commit();
  notifications.forEach(displayAlert);
}

function appIcon() {
  if (process.platform==='win32') {
    const icon=nativeImage.createFromPath(WINDOWS_ICON);
    if (!icon.isEmpty()) return icon;
  }
  return nativeImage.createFromPath(path.join(ASSETS,'app-icon.png'));
}

function showWindow() {
  if (!window || window.isDestroyed()) createWindow();
  window.show();
  window.focus();
}

function createWindow() {
  window=new BrowserWindow({
    title:'Job Hunter '+app.getVersion(),width:1440,height:940,minWidth:760,minHeight:620,backgroundColor:(data.settings.theme==='dark'||(data.settings.theme==='system'&&nativeTheme.shouldUseDarkColors))?'#14111e':'#f8f7fc',show:false,icon:appIcon(),
    webPreferences:{preload:path.join(__dirname,'preload.cjs'),nodeIntegration:false,contextIsolation:true,sandbox:true}
  });
  if (process.platform==='win32') {
    const launcher=app.isPackaged?'"'+process.execPath+'"':'"'+process.execPath+'" "'+app.getAppPath()+'"';
    window.setAppDetails({appId:WINDOWS_APP_ID,appIconPath:WINDOWS_ICON,relaunchCommand:launcher,relaunchDisplayName:'Job Hunter'});
  }
  window.setMenuBarVisibility(false);
  window.webContents.setWindowOpenHandler(()=>({action:'deny'}));
  window.webContents.on('will-navigate',(event,details)=>{
    const address=typeof details==='string'?details:details.url;
    if (address!==localPage) event.preventDefault();
  });
  window.on('ready-to-show',()=>window.show());
  window.on('show',()=>publish());
  window.on('restore',()=>publish());
  window.on('resize',resizeBrowser);
  window.on('close',(event)=>{
    if (quitting || !tray) return;
    event.preventDefault();
    window.hide();
  });
  window.on('closed',()=>{
    if (browser && !browser.webContents.isDestroyed()) browser.webContents.close();
    browser=null;
    window=null;
  });
  window.loadFile(homePage);
}

function createTray() {
  const image=appIcon();
  if (image.isEmpty()) return;
  try {
    tray=new Tray(image.resize({width:24,height:24}));
    tray.setToolTip('Job Hunter');
    tray.setContextMenu(Menu.buildFromTemplate([
      {label:'Abrir Job Hunter',click:showWindow},
      {label:'Buscar agora',click:()=>{showWindow();void run();}},
      {type:'separator'},
      {label:'Sair do Job Hunter',click:()=>app.quit()}
    ]));
    tray.on('click',showWindow);
    tray.on('double-click',showWindow);
  } catch { tray=null; }
}

function resizeBrowser() {
  if (!browser || !window) return;
  const [width,height]=window.getContentSize();
  browser.setBounds({x:0,y:62,width,height:Math.max(0,height-62)});
}

function sendBrowser(overrides={}) {
  const contents=browser?.webContents;
  browserState={
    open:!!contents,url:contents?.getURL()||browserState.url,canGoBack:contents?.navigationHistory.canGoBack()||false,
    loading:contents?.isLoading()||false,failed:false,...overrides
  };
  if (browser) browser.setVisible(!browserState.failed);
  if (window && !window.isDestroyed()) window.webContents.send('hunter:browser',browserState);
  return browserState;
}

function externalView() {
  const view=new WebContentsView({webPreferences:{session:getPortalSession(),contextIsolation:true,sandbox:true,nodeIntegration:false}});
  const contents=view.webContents;
  contents.setWindowOpenHandler(({url:address})=>{
    if (url(address)) setImmediate(()=>contents.isDestroyed() ? null : contents.loadURL(address).catch(()=>sendBrowser({failed:true,url:address})));
    return {action:'deny'};
  });
  for (const topic of ['will-navigate','will-redirect','will-frame-navigate']) {
    contents.on(topic,(event,details)=>{
      const address=typeof details==='string'?details:details.url;
      if (!url(address) && address!=='about:blank') event.preventDefault();
    });
  }
  contents.on('did-navigate',(_event,address,status)=>sendBrowser({failed:status>=400,url:address}));
  contents.on('did-stop-loading',()=>sendBrowser({failed:browserState.failed,loading:false}));
  contents.on('did-navigate-in-page',()=>sendBrowser());
  contents.on('did-start-loading',()=>sendBrowser());
  contents.on('did-fail-load',(_event,code,_description,address,isMainFrame)=>{
    if (isMainFrame && code!==-3) sendBrowser({failed:true,url:address});
  });
  return view;
}

function getPortalSession() {
  if (!portalSession) {
    portalSession=session.fromPartition('persist:jobhunter-portais'+(account?'-'+account.id:''));
    portalSession.setPermissionRequestHandler((_contents,_permission,callback)=>callback(false));
    portalSession.setPermissionCheckHandler(()=>false);
  }
  return portalSession;
}

function openBrowser(address) {
  if (!url(address)) throw new Error('Link de candidatura inválido.');
  if (!browser) {
    browser=externalView();
    window.contentView.addChildView(browser);
    resizeBrowser();
  }
  void browser.webContents.loadURL(address).catch(()=>{if(browser)sendBrowser({failed:true,url:address});});
  return sendBrowser({url:address,loading:true});
}

function closeBrowser() {
  if (browser) {
    window.contentView.removeChildView(browser);
    const old=browser;
    browser=null;
    old.webContents.close();
  }
  return sendBrowser({url:''});
}

function findJob(id) {
  return data.jobs.find((job)=>job.id===id);
}

function manualSite(id) {
  return data.manualApplications.find((entry)=>entry.id===id)?.site;
}

function updateProfile(payload) {
  const name=clean(payload.name,100);
  const course=clean(payload.course,150);
  const graduation=clean(payload.graduation,7);
  if (!name || (graduation && !/^20\d\d-(?:0[1-9]|1[0-2])$/.test(graduation))) throw new Error('Informe o nome e, se for o caso, uma previsão de conclusão válida.');
  if (!Array.isArray(payload.skills)) throw new Error('Lista de competências inválida.');
  data.profile={...data.profile,name,course,graduation,period:clean(payload.period,40),experience:clean(payload.experience,300),
    skills:[...new Set(payload.skills.map((skill)=>clean(skill,80)).filter(Boolean))].slice(0,40)};
  updateRadarMatches();
  return commit();
}

function updateRadarMatches() {
  const {radar}=data.settings;
  if (!radar) return;
  const now=Date.now();
  for (const job of data.jobs) {
    const match=fitRadar(job,data.profile,radar,now);
    job.radarMatch=Boolean(match);
    if (match) Object.assign(job,match);
  }
}

function requireTrackedJob(id) {
  if (!findJob(id) && !(data.demo && /^demo-[0-4]$/.test(id))) throw new Error('Vaga indisponível.');
}

function startApplication(id) {
  requireTrackedJob(id);
  if (activeApplication(data.applications[id])) return state();
  data.applications[id]=applicationEntry(data.applications[id],{active:true});
  return commit();
}

function updateManualApplication(payload) {
  if (payload.portalId && !JOB_SOURCES.some((source)=>source.id===payload.portalId && source.url)) throw new Error('Selecione um portal válido.');
  const previous=data.manualApplications;
  data.manualApplications=saveManualApplication(previous,payload);
  try { return commit(); }
  catch (error) {
    data.manualApplications=previous;
    throw error;
  }
}

async function chooseCompanyLogo() {
  const choice=await dialog.showOpenDialog(window,{
    title:'Escolher logo da empresa',properties:['openFile'],filters:[{name:'Imagens PNG ou JPEG',extensions:['png','jpg','jpeg']}]
  });
  const filename=choice.filePaths[0];
  if (choice.canceled || !filename) return {};
  if (statSync(filename).size>10*1024*1024) throw new Error('Escolha uma imagem de até 10 MB.');
  const image=nativeImage.createFromBuffer(readFileSync(filename));
  if (image.isEmpty()) throw new Error('Escolha uma imagem PNG ou JPEG válida.');
  const {width,height}=image.getSize();
  const logo=Math.max(width,height)>128?image.resize(width>=height?{width:128}:{height:128}):image;
  return {logoImage:'data:image/png;base64,'+logo.toPNG().toString('base64')};
}

function accountStatus() {
  return {
    enabled:!!accountService,signedIn:!!account,email:account?.email || '',busy:accountBusy,sync:syncStatus,
    canImport:!!account && !!legacyData && !data.legacyImported
  };
}

function publishAccount() {
  if (window && !window.isDestroyed()) window.webContents.send('hunter:account-status',accountStatus());
}

function scheduleSync(delay=650) {
  if (!account) return;
  if (delay && data.cloudBase && isDeepStrictEqual(data.cloudBase,syncSnapshot(data))) return;
  clearTimeout(syncTimer);
  syncTimer=setTimeout(()=>void syncAccount(),delay);
}

function pullMuseJobs(current) {
  if (!current || account!==current || data.demo || quitting) return;
  if (musePull?.account===current) return musePull.promise;
  const promise=refreshMuseJobs(current).catch(()=>{
    if (account===current && !data.demo && !quitting) { museStatus='error'; publish(); }
  }).finally(()=>{
    if (musePull?.promise===promise) musePull=null;
  });
  musePull={account:current,promise};
  return promise;
}

async function refreshMuseJobs(current) {
  let rows;
  try {
    rows=await accountService.readMuseJobs(current.id,new Date(Date.now()-30*DAY).toISOString());
  } catch (error) {
    if (account!==current || data.demo || quitting) return;
    const status=['42P01','PGRST205'].includes(error.code)?'unavailable':'error';
    if (museStatus!==status) { museStatus=status; publish(); }
    return;
  }
  if (account!==current || data.demo || quitting) return;
  const now=Date.now();
  const jobs=rows.map((row)=>museJobToJob(row,data.profile,data.settings,now)).filter(Boolean);
  const oldJobs=data.jobs;
  const oldSeen=data.seen;
  const statusChanged=museStatus!=='ok';
  museStatus='ok';
  const notice=newJobsAlert(mergeJobs({jobs,closedUrls:[]},now),now);
  const jobsChanged=!isDeepStrictEqual(oldJobs,data.jobs);
  if (notice || jobsChanged || !isDeepStrictEqual(oldSeen,data.seen)) save();
  if (statusChanged || jobsChanged || notice) publish();
  if (notice) displayAlert(notice);
}

function syncAccount() {
  if (syncTask) return syncTask;
  const current=account;
  if (!current) return;
  syncStatus='working';
  publishAccount();
  syncTask=reconcile(accountService,current.id,current.baseline,()=>account===current?data:null)
    .then((result)=>{
      if (!result || account!==current) return;
      const changed=!isDeepStrictEqual(syncSnapshot(data),syncSnapshot(result.data));
      const newBase=!isDeepStrictEqual(data.cloudBase,result.data.cloudBase);
      data=result.data;
      if (changed) {
        updateRadarMatches();
        arm();
        publish();
      }
      if (changed || newBase) save();
      syncStatus='synced';
      if (result.pending) scheduleSync();
    })
    .catch(()=>{if (account===current) syncStatus='error';})
    .then(()=>{publishAccount();return pullMuseJobs(current);})
    .catch(()=>{if (account===current && !data.demo) {museStatus='error';publish();}})
    .finally(()=>{syncTask=null;publishAccount();});
  return syncTask;
}

function setupAccount(user) {
  if (!/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(user.id)) throw new Error('Conta inválida.');
  const name=clean(user.user_metadata?.full_name || user.user_metadata?.name || user.email?.split('@')[0],100) || 'Meu perfil';
  const freshData={...structuredClone(initial),saved:[],profile:{
    name,course:'',period:'',graduation:'',experience:'',skills:[],resumeName:''
  }};
  const accountDir=path.join(app.getPath('userData'),'accounts',user.id);
  mkdirSync(accountDir,{recursive:true,mode:0o700});
  statePath=path.join(accountDir,'hunter.json');
  data=readState(statePath,freshData);
  account={id:user.id,email:user.email || '',baseline:syncSnapshot(freshData)};
  museStatus=null;
  arm();
  publish();
  scheduleSync(0);
}

const accountCommands={
  state:accountStatus,
  sendCode:({email})=>accountService.sendCode(email),
  verify:async ({email,code})=>{setupAccount(await accountService.verify(email,code));},
  google:async ()=>{setupAccount(await accountService.google());showWindow();},
  sync:async ()=>{await syncAccount();},
  import:async ()=>{
    if (!legacyData || data.legacyImported) return;
    await syncAccount();
    if (syncStatus==='error') throw new Error('Conecte-se à internet e sincronize antes de importar o histórico.');
    const current=syncSnapshot(data);
    const keepProfile=!isDeepStrictEqual(current.profile,account.baseline.profile) ||
      !isDeepStrictEqual(current.preferences,account.baseline.preferences);
    data=importHistory(data,legacyData,keepProfile);
    updateRadarMatches();
    arm();
    commit();
  },
  signOut:async ()=>{
    if (running || importing || activeRequests) throw new Error('Aguarde a operação atual terminar antes de sair.');
    clearTimeout(timer);
    clearTimeout(syncTimer);
    await syncTask;
    clearTimeout(syncTimer);
    try { await accountService.signOut(); }
    finally {
      if (browser) closeBrowser();
      account=null;
      museStatus=null;
      portalSession=null;
      nativeAlerts.forEach((notification)=>notification.close());
      syncStatus='idle';
      statePath=null;
      data=structuredClone(initial);
      publish();
    }
  }
};

const commands={
  state,
  enable:()=>{
    data.demo=false;
    data.status.failures=0;
    data.status.firstFailure=null;
    data.status.persistentAlert=false;
    arm();
    commit();
    void run();
    return state();
  },
  demo:()=>{
    data.demo=true;
    arm();
    return commit();
  },
  scan:()=>{void run();return state();},
  updateRadar:(payload)=>{
    const radar=radarPreferences(payload);
    if (!radar.levels.length) throw new Error('Selecione pelo menos um nível de vaga.');
    if (!Array.isArray(payload.modes) || !payload.modes.length || payload.modes.some((mode)=>!MODES.includes(mode))) {
      throw new Error('Selecione pelo menos uma modalidade.');
    }
    if (!careerTerms(radar,data.profile).length) throw new Error('Informe uma área, um cargo ou salve um curso no perfil.');
    if (payload.modes.some((mode)=>mode!=='Remoto') && !radar.locations.length) throw new Error('Informe pelo menos uma localidade presencial ou híbrida.');
    if (payload.modes.includes('Remoto') && !radar.remoteLocations.length) throw new Error('Informe de onde você pode trabalhar remotamente.');
    data.settings={...data.settings,radar,modes:[...new Set(payload.modes)]};
    updateRadarMatches();
    arm();
    return commit();
  },
  dismissJob:({id})=>{
    const job=findJob(id);
    if (!job && !(data.demo && /^demo-[0-4]$/.test(id))) throw new Error('Vaga indisponível.');
    const keys=job?fingerprints(job).filter((key)=>!key.startsWith('role:')):[id];
    data.dismissed=[...new Set([...data.dismissed,...keys])];
    if (job && !data.saved.includes(id) && !activeApplication(data.applications[id])) data.jobs=data.jobs.filter((item)=>item.id!==id);
    return commit();
  },
  importJob:async ({address})=>{
    const importUrl=clean(address,8192);
    if (!url(importUrl)) throw new Error('Cole o link HTTPS de um anúncio.');
    if (running || importing) throw new Error('Aguarde a busca atual terminar.');
    importing=true;
    try {
      const result=await scanInWorker({settings:data.settings,user:data.profile,key:apiKey(),importUrl},()=>{});
      if (result.kind==='filtered') throw new Error('A vaga está fora das preferências do radar.');
      if (result.kind==='closed') throw new Error('A vaga está encerrada ou fora dos últimos 30 dias.');
      if (result.kind!=='verified') throw new Error('Não foi possível confirmar a página original. Cole o link direto da vaga no portal.');
      if (!coverageAllows(result.job,data.settings)) throw new Error('A vaga está fora das preferências do radar.');
      const keys=fingerprints(result.job);
      data.dismissed=data.dismissed.filter((key)=>!keys.includes(key));
      mergeJobs({jobs:[result.job],closedUrls:[]});
      data.demo=false;
      const found=data.jobs.find((job)=>fingerprints(job).some((key)=>keys.includes(key)));
      return {...commit(),importedJobId:found?.id};
    } finally {
      importing=false;
      arm();
      publish();
    }
  },
  toggleSaved:({id})=>{
    if (!findJob(id) && !/^demo-[0-4]$/.test(id)) throw new Error('Vaga indisponível.');
    const index=data.saved.indexOf(id);
    if (index<0) data.saved.push(id);
    else data.saved.splice(index,1);
    return commit();
  },
  updateProfile,
  updateSettings:({auto,notifications,modes,includeSaoPaulo,includeInternational})=>{
    if (!Array.isArray(modes)||!modes.length||modes.some((mode)=>!MODES.includes(mode))) {
      throw new Error('Escolha pelo menos uma modalidade válida.');
    }
    data.settings={...data.settings,auto:!!auto,notifications:!!notifications,modes:[...new Set(modes)],includeSaoPaulo:includeSaoPaulo===undefined?data.settings.includeSaoPaulo:!!includeSaoPaulo,includeInternational:includeInternational===undefined?data.settings.includeInternational:!!includeInternational};
    arm();
    return commit();
  },
  updateSources:({sourceIds,googleSearch=data.settings.googleSearch,firecrawl})=>{
    if (!Array.isArray(sourceIds) || sourceIds.some((id)=>!SOURCE_IDS.includes(id)) || (!sourceIds.length&&!googleSearch&&!firecrawl)) {
      throw new Error('Mantenha pelo menos uma fonte de pesquisa.');
    }
    data.settings={...data.settings,sourceIds:[...new Set(sourceIds)],googleSearch:!!googleSearch,firecrawl:!!firecrawl};
    arm();
    return commit();
  },
  updateTheme:({theme})=>{
    if (!THEMES.includes(theme)) throw new Error('Tema inválido.');
    data.settings={...data.settings,theme};
    return commit();
  },
  readAlerts:()=>{
    data.alerts=data.alerts.map((entry)=>({...entry,read:true}));
    return commit();
  },
  openBrowser:({id,portal,original})=>{
    const job=findJob(id);
    if (job) {
      const page=openBrowser(original?job.sourceUrl:job.applyUrl);
      startApplication(id);
      return page;
    }
    const source=JOB_SOURCES.find((entry)=>entry.id===portal);
    if (source?.url) return openBrowser(source.url);
    throw new Error('Vaga ou portal indisponível.');
  },
  openGoogleSearch:()=>{
    const address=url(data.status.googleSearchUrl);
    if (address?.hostname!=='www.google.com' || address.pathname!=='/search') throw new Error('Faça uma busca para preparar a pesquisa no Google.');
    return openBrowser(address.href);
  },
  openManualSite:({id})=>{
    const address=manualSite(id);
    if (!address) throw new Error('Site da vaga não informado.');
    return openBrowser(address);
  },
  closeBrowser,
  browserBack:()=>{
    const history=browser?.webContents.navigationHistory;
    if (history?.canGoBack()) history.goBack();
    return sendBrowser();
  },
  browserReload:()=>{
    if (browser?.webContents.getURL()) browser.webContents.reload();
    else if (browser&&url(browserState.url)) void browser.webContents.loadURL(browserState.url).catch(()=>sendBrowser({failed:true}));
    return sendBrowser();
  },
  copyLink:({id})=>{
    const address=findJob(id)?.applyUrl || manualSite(id);
    if (!address) throw new Error('Link da vaga indisponível.');
    clipboard.writeText(address);
    return {};
  },
  startApplication:({id})=>startApplication(id),
  markApplied:({id})=>{
    requireTrackedJob(id);
    const previous=data.applications[id];
    const now=new Date().toISOString();
    data.applications[id]=applicationEntry(previous,{active:true,status:'submitted',submittedAt:activeApplication(previous)?.submittedAt || now},now);
    return commit();
  },
  updateApplication:({id,status,notes})=>{
    const manual=data.manualApplications.find((entry)=>entry.id===id);
    if (manual) return updateManualApplication({...manual,status,notes});
    requireTrackedJob(id);
    const previous=activeApplication(data.applications[id]);
    if (!previous || !APPLICATION_STATES.some((item)=>item.id===status)) throw new Error('Selecione uma etapa válida.');
    const now=new Date().toISOString();
    const submittedAt=previous.submittedAt || (status==='started'?null:now);
    data.applications[id]=applicationEntry(previous,{status,notes:clean(notes,4000),submittedAt},now);
    return commit();
  },
  restoreApplication:({id})=>{
    requireTrackedJob(id);
    const previous=activeApplication(data.applications[id]);
    if (!previous) return state();
    data.applications[id]=applicationEntry(previous,{active:false});
    return commit();
  },
  saveManualApplication:updateManualApplication,
  chooseCompanyLogo,
  resume:async ()=>{
    const selected=await dialog.showOpenDialog(window,{title:'Selecione seu currículo',properties:['openFile'],filters:[{name:'Currículo em PDF',extensions:['pdf']}]});
    if (!selected.canceled && selected.filePaths[0]) {
      data.resumePath=selected.filePaths[0];
      data.profile.resumeName=path.basename(data.resumePath);
      return commit();
    }
    return state();
  },
  removeResume:()=>{
    data.resumePath='';
    data.profile.resumeName='';
    return commit();
  },
  showResume:()=>{
    if (!data.resumePath || !existsSync(data.resumePath)) throw new Error('Arquivo não localizado. Selecione o PDF de novo em Meu perfil.');
    shell.showItemInFolder(data.resumePath);
    return {};
  },
  clearSessions:async ()=>{
    closeBrowser();
    const browsing=getPortalSession();
    await browsing.clearStorageData();
    await browsing.clearCache();
    return {};
  }
};

if (!app.requestSingleInstanceLock()) {
  if (process.platform==='win32') {
    dialog.showErrorBox('Job Hunter '+app.getVersion(),'Já existe um Job Hunter em execução. Para abrir esta versão, clique com o botão direito no ícone do Job Hunter perto do relógio do Windows, selecione “Sair do Job Hunter” e abra novamente o executável desta versão.');
  }
  app.quit();
} else {
  app.on('second-instance',showWindow);
  app.on('activate',showWindow);
  app.on('before-quit',()=>{
    quitting=true;
    clearTimeout(timer);
    clearTimeout(syncTimer);
    clearInterval(syncInterval);
    radarWorker?.kill();
  });
  app.on('window-all-closed',()=>{if(!tray&&process.platform!=='darwin')app.quit();});
  app.whenReady().then(()=>{
    const userData=app.getPath('userData');
    statePath=path.join(userData,'hunter.json');
    data=readState();
    const config=readConfig(path.join(__dirname,'release-config.json'));
    if (config) {
      legacyData=hasLocalHistory(data,initial.profile)?data:null;
      data=structuredClone(initial);
      statePath=null;
      const storage=encryptedStorage(path.join(userData,'account-session'),safeStorage);
      accountService=createAccountService(config,storage,(address)=>shell.openExternal(address));
      accountBusy=true;
    }
    updates=createUpdates(app,()=>{
      if (window && !window.isDestroyed()) window.webContents.send('hunter:updates',updates.state());
    });
    const allowed=(event)=>event.sender===window?.webContents && event.senderFrame?.url===localPage &&
      event.senderFrame===event.sender.mainFrame;
    ipcMain.handle('hunter:request',async (event,action,payload={})=>{
      if (!allowed(event) || !Object.hasOwn(commands,action)) return {error:'Ação indisponível.'};
      if (accountService && !account) return {error:'Entre na sua conta para abrir o radar.'};
      if (action==='state') return state();
      if (accountBusy) return {error:'Aguarde a operação da conta terminar.'};
      activeRequests++;
      try { return await commands[action](payload); }
      catch (error) { return {error:error.message||'A ação não foi concluída.'}; }
      finally { activeRequests--; }
    });
    ipcMain.handle('hunter:account',async (event,action,payload={})=>{
      if (!allowed(event) || !Object.hasOwn(accountCommands,action)) return {error:'Ação indisponível.'};
      if (action==='state') return accountStatus();
      const requiresAccount=['sync','import','signOut'].includes(action);
      if (!accountService || accountBusy || requiresAccount!==!!account) return {error:'Esta ação da conta está indisponível.'};
      accountBusy=true;
      publishAccount();
      try {
        const result=await accountCommands[action](payload);
        return action==='sendCode'?{email:result}:{};
      } catch (error) { return {error:error.message || 'A ação da conta não foi concluída.'}; }
      finally { accountBusy=false;publishAccount();arm(); }
    });
    ipcMain.handle('hunter:updates',async (event,action)=>{
      if (!allowed(event) || !['state','check','install'].includes(action)) return {error:'Ação indisponível.'};
      if (action==='install' && (running || importing || activeRequests || accountBusy)) {
        return {error:'Aguarde a operação atual terminar para reiniciar.'};
      }
      if (action!=='state') await updates[action]?.();
      return updates.state();
    });
    if (app.dock) app.dock.setIcon(appIcon());
    createWindow();
    createTray();
    arm();
    if (accountService) {
      accountService.restore().then((user)=>{if (user) setupAccount(user);})
        .catch(()=>{}).finally(()=>{accountBusy=false;publishAccount();});
      syncInterval=setInterval(()=>void syncAccount(),45000);
    }
    powerMonitor.on('resume',()=>{if(!running){arm();publish();}scheduleSync(0);});
  }).catch((error)=>{dialog.showErrorBox('Job Hunter',error.message);app.quit();});
}
