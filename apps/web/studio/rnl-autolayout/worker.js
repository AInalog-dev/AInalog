// Dedicated ES Module Web Worker that lazily loads the official RNL 0.5.7 WASM solver
// only when an unplaced plain netlist is imported or the user requests auto-layout.
import {loadSolver} from '../../vendor/rnl-solver/solver.js';

let loading=null;

function ensureSolver(){
  if(!loading){
    loading=(async()=>{
      postMessage({load:{phase:'download'}});
      const url=new URL('../../vendor/rnl-solver/rnl_solver_wasm.wasm',import.meta.url);
      const resp=await fetch(url);
      if(!resp.ok)throw Error(`无法加载 RNL Solver WASM（HTTP ${resp.status}）`);
      const bytes=new Uint8Array(await resp.arrayBuffer());
      postMessage({load:{phase:'compile'}});
      const mod=await WebAssembly.compile(bytes);
      const solver=await loadSolver(mod);
      postMessage({load:{phase:'ready'}});
      return solver;
    })();
    loading.catch(()=>{loading=null;});
  }
  return loading;
}

self.addEventListener('message',async event=>{
  const msg=event.data||{};
  const id=msg.id;
  try{
    const solver=await ensureSolver();
    const answer=solver.solve(msg.request,progressEvent=>{
      postMessage({id,progress:progressEvent});
    });
    postMessage({id,answer});
  }catch(error){
    postMessage({id,error:error instanceof Error?error.message:String(error)});
  }
});
