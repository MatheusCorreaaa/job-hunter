'use strict';

const {scan,publicFetch}=require('./jobs.cjs');
const {parentPort}=process;
function searchJooble(queries,signal) {
  signal.throwIfAborted();
  return new Promise((resolve,reject)=>{
    function cleanup() {
      parentPort.removeListener('message',receive);
      signal.removeEventListener('abort',abort);
    }
    function receive({data}) {
      if (!Array.isArray(data.jooble)) return;
      cleanup();
      resolve(data.jooble);
    }
    function abort() {
      cleanup();
      reject(signal.reason);
    }
    parentPort.on('message',receive);
    signal.addEventListener('abort',abort,{once:true});
    parentPort.postMessage({jooble:queries});
  });
}

parentPort.once('message',({data})=>{
  scan({
    ...data,
    fetcher:publicFetch,
    searchJooble,
    onProgress:(progress)=>parentPort.postMessage({progress})
  }).then(
    (result)=>parentPort.postMessage({result}),
    ()=>parentPort.postMessage({error:true})
  );
});
