'use strict';

const {isDeepStrictEqual}=require('node:util');
const {JOB_MODES,radarPreferences}=require('./src/workflow.js');

const PROFILE_FIELDS=['name','course','period','graduation','experience','skills'];
const RADAR_FIELDS=['radar','modes','includeSaoPaulo','includeInternational'];
const SECTIONS=['profile','preferences','saved','applications','manual','jobs'];
const jobId=(id)=>typeof id==='string' && (/^[\da-f]{24}$/i.test(id) || /^demo-[0-4]$/.test(id));
const realJobId=(id)=>jobId(id) && !id.startsWith('demo-');
const object=(value)=>value && typeof value==='object' && !Array.isArray(value);
const pick=(value,keys)=>Object.fromEntries(keys.filter((key)=>Object.hasOwn(value,key) && value[key]!==undefined).map((key)=>[key,value[key]]));
const byId=(entries)=>Object.fromEntries(entries.map((entry)=>[entry.id,entry]));

function snapshot(data) {
  const saved=data.saved.filter(realJobId);
  const applications=Object.fromEntries(Object.entries(data.applications).filter(([id])=>realJobId(id)));
  const keep=new Set([...saved,...Object.keys(applications)]);
  return {
    profile:pick(data.profile,PROFILE_FIELDS),
    preferences:{...pick(data.settings,RADAR_FIELDS),demo:data.demo},
    saved:Object.fromEntries(saved.map((id)=>[id,true])),
    applications,
    manual:byId(data.manualApplications),
    jobs:byId(data.jobs.filter((job)=>keep.has(job.id)))
  };
}

function changes(before,after) {
  const edits={};
  for (const section of SECTIONS) {
    const previous=before[section];
    const current=after[section];
    const patch=new Map();
    for (const key of new Set([...Object.keys(previous),...Object.keys(current)])) {
      if (!Object.hasOwn(current,key)) patch.set(key,null);
      else if (!isDeepStrictEqual(previous[key],current[key])) patch.set(key,current[key]);
    }
    if (patch.size) edits[section]=patch;
  }
  return edits;
}

function withChanges(base,edits) {
  const result={...base};
  for (const [section,patch] of Object.entries(edits)) {
    const entries=new Map(Object.entries(result[section]));
    for (const [key,value] of patch) {
      if (value===null) entries.delete(key);
      else entries.set(key,value);
    }
    result[section]=Object.fromEntries(entries);
  }
  return result;
}

function mergeState(data,payload) {
  if (!object(payload) || SECTIONS.some((key)=>!Object.hasOwn(payload,key) || !object(payload[key])) ||
      typeof payload.profile.name!=='string' || !Array.isArray(payload.profile.skills) ||
      payload.profile.skills.some((skill)=>typeof skill!=='string') ||
      !Array.isArray(payload.preferences.modes) || !payload.preferences.modes.length ||
      payload.preferences.modes.some((mode)=>!JOB_MODES.includes(mode)) ||
      Object.entries(payload.jobs).some(([id,job])=>!realJobId(id) || job?.id!==id || !Array.isArray(job.skills)) ||
      Object.entries(payload.applications).some(([id,entry])=>!realJobId(id) || !(object(entry) || typeof entry==='string')) ||
      Object.entries(payload.manual).some(([id,entry])=>entry?.id!==id || typeof entry.title!=='string' || typeof entry.company!=='string')) {
    throw new Error('Os dados da conta estão em um formato incompatível.');
  }
  const localJobs=new Map(data.jobs.map((job)=>[job.id,job]));
  for (const job of Object.values(payload.jobs)) localJobs.set(job.id,job);
  const applications=Object.fromEntries(Object.entries(data.applications).filter(([id])=>id.startsWith('demo-')));
  const settings={...data.settings,...pick(payload.preferences,RADAR_FIELDS)};
  settings.radar=payload.preferences.radar?radarPreferences(payload.preferences.radar):undefined;
  return {
    ...data,
    demo:payload.preferences.demo!==false,
    profile:{...data.profile,...pick(payload.profile,PROFILE_FIELDS)},
    settings,
    saved:[...data.saved.filter((id)=>id.startsWith('demo-')),...Object.keys(payload.saved).filter(realJobId)],
    applications:{...applications,...payload.applications},
    manualApplications:Object.values(payload.manual).sort((a,b)=>String(b.createdAt).localeCompare(String(a.createdAt))),
    jobs:[...localJobs.values()]
  };
}

function hasLocalHistory(data,initialProfile) {
  return !data.demo || !!data.settings.radar || data.saved.some(realJobId) ||
    Object.keys(data.applications).some(realJobId) || data.manualApplications.length>0 ||
    !isDeepStrictEqual(pick(data.profile,PROFILE_FIELDS),pick(initialProfile,PROFILE_FIELDS));
}

function importHistory(current,legacy,keepProfile) {
  const imported=snapshot(legacy);
  const existing=snapshot(current);
  if (keepProfile) {
    imported.profile=existing.profile;
    imported.preferences=existing.preferences;
  }
  for (const section of ['saved','applications','manual','jobs']) {
    imported[section]={...imported[section],...existing[section]};
  }
  if (!existing.preferences.demo) imported.preferences.demo=false;
  const migrated=mergeState(current,imported);
  return {
    ...migrated,legacyImported:true,
    resumePath:current.resumePath || legacy.resumePath,
    profile:{...migrated.profile,resumeName:current.profile.resumeName || legacy.profile.resumeName}
  };
}

async function reconcile(service,id,baseline,readCurrent) {
  for (let attempt=0;attempt<3;attempt++) {
    const remote=await service.readState(id);
    const current=readCurrent();
    if (!current) return null;
    const before=snapshot(current);
    const remoteData=remote?.payload || baseline;
    const merged=withChanges(remoteData,changes(current.cloudBase || baseline,before));
    mergeState(current,merged);
    if (!isDeepStrictEqual(remoteData,merged) && !await service.writeState(id,remote,merged)) continue;
    const after=readCurrent();
    if (!after) return null;
    const pending=changes(before,snapshot(after));
    return {
      data:{...mergeState(after,withChanges(merged,pending)),cloudBase:merged},
      pending:Object.keys(pending).length>0
    };
  }
  throw new Error('Outra sessão alterou os dados. A sincronização será tentada novamente.');
}

module.exports={snapshot,changes,withChanges,mergeState,hasLocalHistory,importHistory,reconcile};
