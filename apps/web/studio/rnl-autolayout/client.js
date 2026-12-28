// Non-blocking browser Web Worker client (and injectable Node test seam) for
// automatic schematic placement & orthogonal routing via official RNL 0.6.7 WASM solver.
import {
  detectNetlistDialect,
  hasAuthoredRnlGeometry,
  preparePlainNetlistForSolver,
  summarizeSolvedDocument,
} from './prepare.js';

import {projectSource} from '../reference-source.js';

let activeWorker=null;
let nextId=1;

function getWorker(){
  if(!activeWorker){
    activeWorker=new Worker(new URL('./worker.js',import.meta.url),{type:'module'});
  }
  return activeWorker;
}

function resetWorker(){
  if(activeWorker){
    try{activeWorker.terminate();}catch{}
    activeWorker=null;
  }
}

function runSolverInWorker(request,{onProgress,signal}={}){
  return new Promise((resolve,reject)=>{
    if(signal?.aborted){reject(Error('自动布局已取消'));return;}
    const id=nextId++;
    const worker=getWorker();
    let settled=false;
    const cleanup=()=>{
      worker.removeEventListener('message',onMessage);
      worker.removeEventListener('error',onError);
      signal?.removeEventListener('abort',onAbort);
    };
    const onAbort=()=>{
      if(settled)return;
      settled=true;
      cleanup();
      resetWorker();
      reject(Error('自动布局已取消'));
    };
    const onError=event=>{
      if(settled)return;
      settled=true;
      cleanup();
      resetWorker();
      reject(Error(event?.message||'RNL Solver Worker 运行异常'));
    };
    const onMessage=event=>{
      const data=event.data||{};
      if(data.load){
        onProgress?.({phase:data.load.phase});
        return;
      }
      if(data.id!==id)return;
      if(data.progress){
        onProgress?.(data.progress);
        return;
      }
      settled=true;
      cleanup();
      if(data.error){
        reject(Error(data.error));
        return;
      }
      resolve(data.answer);
    };
    worker.addEventListener('message',onMessage);
    worker.addEventListener('error',onError);
    signal?.addEventListener('abort',onAbort,{once:true});
    worker.postMessage({id,request});
  });
}

/**
 * Automatically lay out and route a plain Spectre/SPICE netlist using the vendored
 * official RNL 0.6.7 WASM solver (RNL 0.4, with automatic in-memory RNL 0.3 upgrade).
 */
export async function autoLayoutNetlist({
  entryPath='',
  fileName='circuit.scs',
  text='',
  supportFiles={},
  rnlSnapshot=null,
  dialect=null,
  layout='lines',
  seconds=6,
  timeall=10,
  injectRoutes=true,
  injectPdkSymbols=true,
  onProgress=null,
  signal=null,
  solverOverride=null,
}={}){
  const started=performance.now();
  const cleanEntry=(entryPath||fileName||'circuit.scs').replace(/\\/g,'/').replace(/^\/+/,'');
  const normEntry='/'+cleanEntry;
  const effDialect=dialect||detectNetlistDialect(fileName||cleanEntry,text);

  const prepared=preparePlainNetlistForSolver(text,{
    fileName:fileName||cleanEntry,
    dialect:effDialect,
    injectRoutes,
    injectPdkSymbols,
  });

  const isNetlistFile=p=>/\.(?:scs|sp|spi|spice|cir|ckt|net|cdl)$/i.test(p);
  const files=Object.create(null);
  if(rnlSnapshot&&typeof rnlSnapshot==='object'){
    for(const [k,v] of Object.entries(rnlSnapshot)){
      if(typeof v!=='string')continue;
      const slashK=String(k).replace(/\\/g,'/');
      const nk=slashK.startsWith('/')?slashK:'/'+slashK;
      files[nk]=v;
    }
  }
  const baseDir=cleanEntry.includes('/')?cleanEntry.slice(0,cleanEntry.lastIndexOf('/')+1):'';
  for(const [rel,content] of Object.entries(supportFiles||{})){
    if(typeof content!=='string')continue;
    const cleanRel=String(rel).replace(/\\/g,'/').replace(/^\/+/,'');
    if(!cleanRel)continue;
    if(!Object.hasOwn(files,'/'+baseDir+cleanRel)&&!Object.hasOwn(files,'/'+cleanRel))files['/'+baseDir+cleanRel]=content;
  }
  // Prepare included plain netlist files as well (never touching already-authored/Virtuoso files)
  for(const [k,v] of Object.entries(files)){
    if(k===normEntry||!isNetlistFile(k))continue;
    if(hasAuthoredRnlGeometry(v))continue;
    files[k]=preparePlainNetlistForSolver(v,{
      fileName:k.split(/[\\/]/).pop()||k,
      dialect:effDialect,
      injectRoutes,
      injectPdkSymbols,
    }).text;
  }
  files[normEntry]=prepared.text;

  const safeLayout=['lines','rows','tree'].includes(layout)?layout:'lines';
  const solverConfig=`layout="${safeLayout}",limit="time",seconds=${Math.max(1,Math.min(20,Number(seconds)||6))},safety_seconds=${Math.max(4,Math.min(30,(Number(seconds)||6)+6))}`;
  const {snapshot,maskedSnapshot,coreSnapshot}=projectSource({path:normEntry,snapshot:files});
  const unmaskedSource=maskedSnapshot||snapshot;
  const solverFiles=coreSnapshot||snapshot;
  const request={
    entry:normEntry,
    files:solverFiles,
    dialect:effDialect,
    std:true,
    include_std:true,
    solver_config:solverConfig,
    timeall:Math.max(2,Math.min(30,Number(timeall)||10)),
  };

  let answer;
  try{
    if(solverOverride){
      answer=solverOverride.solve(request,ev=>{
        onProgress?.(ev);
        if(signal?.aborted)return false;
      });
    }else{
      answer=await runSolverInWorker(request,{onProgress,signal});
    }
  }catch(error){
    return {
      ok:false,
      error:error instanceof Error?error.message:String(error),
      dialect:effDialect,
      durationMs:Math.round(performance.now()-started),
    };
  }

  if(!answer||answer.cancelled){
    return {
      ok:false,
      cancelled:true,
      error:'自动布局已取消',
      dialect:effDialect,
      durationMs:Math.round(performance.now()-started),
    };
  }
  if(answer.error||!answer.files||typeof answer.files[normEntry]!=='string'){
    return {
      ok:false,
      error:String(answer.error||'RNL Solver 未返回有效的布局源码'),
      dialect:effDialect,
      durationMs:Math.round(performance.now()-started),
    };
  }

  const nextSnapshot={...files};
  for(const [k,v] of Object.entries(answer.files)){
    if(typeof v!=='string')continue;
    let solved=v;
    if(unmaskedSource[k]!==files[k]){
      const original=files[k].split('\n');
      for(const [i,line] of unmaskedSource[k].split('\n').entries()){
        if(original[i]===line)continue;
        // A solver may insert annotation lines. Only unmask an exact, unique directive.
        const at=solved.split('\n').filter(s=>s===line);
        if(at.length!==1)return {ok:false,error:'无法还原子电路引用 '+k};
        solved=solved.split('\n').map(s=>s===line?original[i]:s).join('\n');
      }
    }
    nextSnapshot[k]=solved;
  }
  const solvedText=nextSnapshot[normEntry];
  const stats=summarizeSolvedDocument(answer.document,answer.report);
  return {
    ok:true,
    text:solvedText,
    rnlSnapshot:nextSnapshot,
    files:nextSnapshot,
    document:answer.document,
    report:answer.report,
    stats,
    layout:safeLayout,
    dialect:effDialect,
    durationMs:Math.round(performance.now()-started),
  };
}
