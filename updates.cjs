'use strict';

const {existsSync,readFileSync}=require('node:fs');
const path=require('node:path');

function changelog(filename) {
  let text;
  try { text=readFileSync(filename,'utf8'); } catch { return []; }
  return text.split(/^## /m).slice(1,7).map((entry)=>{
    const [title,...lines]=entry.trim().split('\n');
    const items=lines.filter((line)=>line.startsWith('- ')).map((line)=>
      line.slice(2).replace(/\[([^\]]+)\]\([^)]+\)/g,'$1').replace(/\*\*|`/g,''));
    return {title,items};
  });
}

function createUpdates(app,notify) {
  const supported=app.isPackaged && process.platform==='win32' &&
    existsSync(path.join(process.resourcesPath,'app-update.yml'));
  const notes=changelog(path.join(__dirname,'CHANGELOG.md'));
  let status={stage:supported?'idle':'unavailable',availableVersion:'',percent:null};
  function update(next) {
    status={...status,...next};
    notify();
  }
  if (!supported) return {state:()=>({...status,notes})};

  const {autoUpdater}=require('electron-updater');
  autoUpdater.autoDownload=true;
  autoUpdater.autoInstallOnAppQuit=true;
  autoUpdater.allowPrerelease=false;
  autoUpdater.on('checking-for-update',()=>update({stage:'checking',percent:null}));
  autoUpdater.on('update-not-available',()=>update({stage:'current',availableVersion:'',percent:null}));
  autoUpdater.on('update-available',(info)=>update({stage:'downloading',availableVersion:info.version,percent:0}));
  autoUpdater.on('download-progress',(progress)=>update({stage:'downloading',percent:Math.round(progress.percent)}));
  autoUpdater.on('update-downloaded',(info)=>update({stage:'ready',availableVersion:info.version,percent:100}));
  autoUpdater.on('error',()=>update({stage:'error',percent:null}));

  async function check() {
    if (['checking','downloading','ready'].includes(status.stage)) return;
    try { await autoUpdater.checkForUpdates(); }
    catch { update({stage:'error',percent:null}); }
  }
  const startup=setTimeout(()=>void check(),3500);
  const periodic=setInterval(()=>void check(),4*60*60*1000);
  app.once('before-quit',()=>{clearTimeout(startup);clearInterval(periodic);});
  return {
    state:()=>({...status,notes}),
    check,
    install() {
      if (status.stage==='ready') autoUpdater.quitAndInstall(false,true);
    }
  };
}

module.exports={createUpdates,changelog};
