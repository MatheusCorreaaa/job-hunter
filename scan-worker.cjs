'use strict';

const {scan,publicFetch}=require('./jobs.cjs');
const {parentPort}=process;
let nextGooglePage=0;

function renderGooglePage(address,signal) {
  if (signal.aborted) return Promise.resolve(null);
  const id=++nextGooglePage;
  return new Promise((resolve)=>{
    function finish(page) {
      parentPort.removeListener('message',receive);
      signal.removeEventListener('abort',abort);
      resolve(page);
    }
    function receive({data}) {
      if (data.google?.id===id) finish(data.google.page);
    }
    const abort=()=>finish(null);
    parentPort.on('message',receive);
    signal.addEventListener('abort',abort,{once:true});
    parentPort.postMessage({google:{id,address}});
  });
}

parentPort.once('message',({data})=>{
  scan({
    ...data,
    fetcher:publicFetch,
    renderGooglePage,
    onProgress:(progress)=>parentPort.postMessage({progress})
  }).then(
    (result)=>parentPort.postMessage({result}),
    ()=>parentPort.postMessage({error:true})
  );
});
