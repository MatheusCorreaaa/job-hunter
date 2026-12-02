'use strict';
const {contextBridge,ipcRenderer}=require('electron');
contextBridge.exposeInMainWorld('hunter',{
  request:(action,data)=>ipcRenderer.invoke('hunter:request',action,data),
  account:(action,data)=>ipcRenderer.invoke('hunter:account',action,data),
  updates:(action)=>ipcRenderer.invoke('hunter:updates',action),
  onAccount:(callback)=>ipcRenderer.on('hunter:account-status',(_event,state)=>callback(state)),
  onUpdates:(callback)=>ipcRenderer.on('hunter:updates',(_event,state)=>callback(state)),
  onState:(callback)=>ipcRenderer.on('hunter:state',(_event,state)=>callback(state)),
  onProgress:(callback)=>ipcRenderer.on('hunter:progress',(_event,progress)=>callback(progress)),
  onRoute:(callback)=>ipcRenderer.on('hunter:route',(_event,route)=>callback(route)),
  onBrowser:(callback)=>ipcRenderer.on('hunter:browser',(_event,state)=>callback(state))
});
