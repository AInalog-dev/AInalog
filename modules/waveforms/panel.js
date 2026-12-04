import {mountNativeDatasets} from './native.js';
import {freshness,resolveSelection} from './mapping.js';
import {displayEnvelope,frameScheduler,logTicks,niceTicks,sampleAtTime} from './rendering.js';

const ANALYSIS_TITLES={
  tran:'TRAN 瞬态',
  ac:'AC 交流',
  dc:'DC 扫描',
  dc_op:'DC 工作点',
  dcop:'DC 工作点',
  op:'DC 工作点',
  noise:'NOISE 噪声',
  stb:'STB 稳定性',
  xf:'XF 传输',
  sp:'S 参数',
  pss:'PSS 稳态',
};
const LOG_ANALYSES=new Set(['ac','noise','stb','xf','sp']);
function datasetKeyFor(sig){return String(sig?.dataset||sig?.analysis||'tran');}
function formatDatasetTab(key,analysis){
  const a=String(analysis||'').toLowerCase();
  const base=ANALYSIS_TITLES[a]||(a?a.toUpperCase():key);
  if(!key||key.toLowerCase()===a||key.toLowerCase()===`${a}.${a}`)return base;
  return `${base} (${key})`;
}
function defaultAxisForAnalysis(analysis){
  const a=String(analysis||'tran').toLowerCase();
  if(LOG_ANALYSES.has(a))return {name:'freq',unit:'Hz',isLog:true};
  if(a==='dc'||a==='dc_op'||a==='dcop'||a==='op')return {name:'sweep',unit:'V',isLog:false};
  return {name:'time',unit:'s',isLog:false};
}

const PALETTES={
  light:['#0f8b6d','#2563eb','#d97706','#dc2626','#7c3aed','#0891b2','#be185d','#4d7c0f'],
  dark:['#34d399','#60a5fa','#fbbf24','#f87171','#a78bfa','#22d3ee','#f472b6','#a3e635'],
};

const THEMES={
  light:{
    bg:'#fcfdfc',plotBg:'#ffffff',frame:'#dde7e2',grid:'#ebf2ee',zero:'#c7d7cf',
    axisText:'#526961',unitBg:'#e7f6f0',unitBorder:'#bce0cf',unitInk:'#115e48',
    cursorA:'#d97706',cursorB:'#7c3aed',cursorText:'#ffffff',
    deltaBg:'rgba(255,255,255,0.92)',deltaBorder:'#cfe0d7',deltaInk:'#17322b',
    hoverLine:'rgba(22,40,49,0.28)',tooltipBg:'rgba(255,255,255,0.95)',tooltipBorder:'#c8dad1',tooltipInk:'#162831',tooltipMuted:'#5f756d',
    emptyInk:'#637a72',zoomFill:'rgba(23,136,104,0.12)',zoomStroke:'#178868',
    pendingBg:'rgba(255,255,255,0.88)',pendingInk:'#566e66',
    areaAlpha:0.075,
  },
  dark:{
    bg:'#0e1820',plotBg:'#111e28',frame:'#233644',grid:'#1a2b37',zero:'#324b5d',
    axisText:'#99b0c0',unitBg:'#15332b',unitBorder:'#255a4c',unitInk:'#5eead4',
    cursorA:'#fbbf24',cursorB:'#c084fc',cursorText:'#0e1820',
    deltaBg:'rgba(14,24,32,0.92)',deltaBorder:'#2c4354',deltaInk:'#dbe9f2',
    hoverLine:'rgba(226,238,246,0.32)',tooltipBg:'rgba(14,24,32,0.94)',tooltipBorder:'#2c4354',tooltipInk:'#e6f0f6',tooltipMuted:'#8fa6b8',
    emptyInk:'#8ea6b8',zoomFill:'rgba(52,211,153,0.14)',zoomStroke:'#34d399',
    pendingBg:'rgba(14,24,32,0.88)',pendingInk:'#99b0c0',
    areaAlpha:0.11,
  },
};

function hexToRgba(hex,alpha){
  const m=/^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex||'');
  if(!m)return `rgba(15,139,109,${alpha})`;
  return `rgba(${parseInt(m[1],16)},${parseInt(m[2],16)},${parseInt(m[3],16)},${alpha})`;
}

export function engineering(value,unit='',precision=4){
  if(value===null||value===undefined||!Number.isFinite(value))return '—';
  if(value===0)return unit?`0 ${unit}`:'0';
  const exp=Math.max(-15,Math.min(9,Math.floor(Math.log10(Math.abs(value))/3)*3));
  const prefix=({'-15':'f','-12':'p','-9':'n','-6':'µ','-3':'m','0':'','3':'k','6':'M','9':'G'})[exp];
  const scaled=Number((value/10**exp).toPrecision(precision));
  return `${scaled}${prefix||unit?' ':''}${prefix}${unit}`;
}

export function mountWaveformPanel(root,{contextAdapter,api,maxTraces=16,followSelection=true,manualSignals=true,managedRun=false,probeAllowed=()=>true,labels={},initialTheme='light'}={}){
  if(!contextAdapter?.getContext||!contextAdapter?.subscribe)throw Error('Shared getContext/subscribe adapter required');
  if(!api||!['jobs','catalog','mapping','waveform'].every(key=>typeof api[key]==='function'))throw Error('Waveform data adapter required');
  root.classList.add('wf-panel');root.setAttribute('aria-label','波形查看器');
  let theme=initialTheme==='dark'?'dark':'light';
  root.dataset.wfTheme=theme;
  // Only constant markup; all external labels are assigned with textContent.
  root.innerHTML=`<div class="wf-top"><h2>Waveforms <small>波形</small></h2><select class="wf-run" aria-label="选择运行"><option value="">选择已保存运行</option></select><button data-action="refresh">刷新运行</button></div>
    <div class="wf-banner" role="status"></div><div class="wf-provenance"></div>
    <div class="wf-body"><aside><div class="wf-datasets" role="tablist" aria-label="仿真分析列表"></div><input class="wf-search" type="search" aria-label="搜索信号" placeholder="搜索已导出信号…"><button type="button" data-action="add-all" disabled>绘制已导出波形</button><div class="wf-list"></div><p class="wf-note">目录仅覆盖已导出信号。电压是节点量；电流需器件端口与方向。</p><p class="wf-note">瞬态与频域/扫描信号均可在上方分析列表中切换。</p></aside>
    <div><div class="wf-toolbar"><button data-action="fit">Fit</button><button data-action="zoom-in" aria-label="放大">＋</button><button data-action="zoom-out" aria-label="缩小">−</button><label>开始(s) <input class="wf-start" type="number" step="any"></label><label>结束(s) <input class="wf-end" type="number" step="any"></label><button data-action="window">应用时间窗</button><button data-action="cancel">取消读取</button></div>
    <canvas class="wf-plot" tabindex="0" aria-label="瞬态波形：滚轮缩放、拖动平移、点击设置游标" role="img"></canvas><div class="wf-legend"></div>
    <div class="wf-toolbar"><label>游标 <select class="wf-cursor-mode" aria-label="活动游标"><option>A</option><option>B</option></select></label><label>A(s) <input class="wf-a" type="number" step="any"></label><label>B(s) <input class="wf-b" type="number" step="any"></label><button data-action="measure">读取游标</button></div><div class="wf-cursors"></div><p class="wf-note wf-data-note"></p><p class="wf-layout-note">滚轮以指针为中心缩放 · 拖动平移 · ←/→平移 · ＋/−缩放 · F适配 · V/A分 pane</p></div></div>
    <div class="wf-status" aria-live="polite"></div><div class="wf-choices"></div><details class="wf-proposal" hidden><summary>下次运行保存建议（仅预览）</summary><pre></pre></details>`;
  const $=s=>root.querySelector(s),plot=$('.wf-plot'),run=$('.wf-run');
  const native=mountNativeDatasets(plot.parentElement,{api,onMode:enabled=>{root.classList.toggle('wf-native-active',enabled);plot.hidden=enabled;}});
  const frames=frameScheduler(draw,requestAnimationFrame,cancelAnimationFrame),drawCache=new WeakMap();
  run.disabled=managedRun;
  let rid='',catalog=null,manifest=null,traces=new Map(),windowRange=null,cursors={a:null,b:null},disposed=false,revision=0,controller=null,lastSelection='',lastContextRun=null,colorIndex=0;
  let activeDataset='',activeAxis={name:'time',unit:'s',isLog:false};
  let refreshTimer=null,activeRead=null,queuedRefresh=false,viewGeneration=0,lastReadAt=0;
  let hoverPos=null;
  let plotBounds={left:64,right:100};
  const listeners=[];const on=(el,event,fn,opts)=>{el.addEventListener(event,fn,opts);listeners.push(()=>el.removeEventListener(event,fn,opts));};
  const traceColor=index=>PALETTES[theme][index%PALETTES[theme].length];
  const status=(message)=>{const node=$('.wf-status');if(node.textContent!==message)node.textContent=message;};
  function context(){return contextAdapter.getContext();}
  function banner(){const f=freshness(manifest,context());$('.wf-banner').textContent=f.message+(!f.ok&&manualSignals?' 可从信号列表查看该运行的历史波形。':'');$('.wf-banner').dataset.state=f.status;}
  function invalidate(){clearTimeout(refreshTimer);refreshTimer=null;queuedRefresh=false;viewGeneration++;controller?.abort();controller=new AbortController();return {version:++revision,signal:controller.signal};}
  const isActive=v=>!disposed&&v===revision;
  function catalogDatasets(){
    const byKey=new Map();
    for(const sig of catalog?.signals||[]){
      const key=datasetKeyFor(sig);
      if(!byKey.has(key))byKey.set(key,{key,analysis:String(sig.analysis||'tran').toLowerCase(),count:0});
      byKey.get(key).count++;
    }
    return [...byKey.values()];
  }
  function bounds(datasetKey=activeDataset){
    const pool=(catalog?.signals||[]).filter(s=>s.status==='available'&&(!datasetKey||datasetKeyFor(s)===datasetKey));
    const ranges=pool.filter(s=>Array.isArray(s.domain)&&s.domain.length===2&&Number.isFinite(s.domain[0])&&Number.isFinite(s.domain[1])&&s.domain[1]>s.domain[0]).map(s=>s.domain);
    if(ranges.length)return [Math.min(...ranges.map(d=>d[0])),Math.max(...ranges.map(d=>d[1]))];
    const loadedPts=[...traces.values()].flatMap(t=>t.data?.points||t.overview?.points||[]);
    if(loadedPts.length>=2){
      const lo=loadedPts[0][0],hi=loadedPts.at(-1)[0];
      if(Number.isFinite(lo)&&Number.isFinite(hi)&&hi>lo)return [lo,hi];
    }
    return [0,1];
  }
  function setWindow(a,b){if(!Number.isFinite(a)||!Number.isFinite(b)||a>=b){status('时间窗需有限数字且开始 < 结束。');return false;}windowRange=[a,b];$('.wf-start').value=a;$('.wf-end').value=b;return true;}
  function setTheme(next){
    const resolved=next==='dark'?'dark':'light';
    if(resolved===theme)return theme;
    theme=resolved;
    root.dataset.wfTheme=theme;
    for(const t of traces.values())t.color=traceColor(t.colorSlot);
    renderLegend();paint();
    return theme;
  }
  function renderDatasets(){
    const box=$('.wf-datasets');if(!box)return;
    const dsList=catalogDatasets();
    box.replaceChildren();
    box.hidden=!dsList.length;
    if(!dsList.length)return;
    if(!activeDataset||!dsList.some(d=>d.key===activeDataset)){
      const preferred=dsList.find(d=>d.analysis==='tran')||dsList.find(d=>!['dc_op','dcop','op'].includes(d.analysis))||dsList[0];
      activeDataset=preferred?.key||'';
      activeAxis=defaultAxisForAnalysis(preferred?.analysis||'tran');
    }
    for(const ds of dsList){
      const active=ds.key===activeDataset;
      const b=document.createElement('button');
      b.type='button';
      b.className='wf-dataset-tab'+(active?' is-active':'');
      b.dataset.datasetKey=ds.key;
      b.dataset.analysis=ds.analysis;
      b.setAttribute('role','tab');
      b.setAttribute('aria-selected',String(active));
      b.title=`${formatDatasetTab(ds.key,ds.analysis)} · ${ds.count} 个信号`;
      const lbl=document.createElement('span');lbl.className='wf-dataset-name';lbl.textContent=formatDatasetTab(ds.key,ds.analysis);
      const cnt=document.createElement('span');cnt.className='wf-dataset-count';cnt.textContent=String(ds.count);
      b.append(lbl,cnt);
      b.onclick=()=>{
        if(activeDataset===ds.key)return;
        activeDataset=ds.key;
        activeAxis=defaultAxisForAnalysis(ds.analysis);
        const isOp=['dc_op','dcop','op'].includes(ds.analysis);
        if(!isOp){
          for(const [tid,tr]of [...traces.entries()])if(datasetKeyFor(tr.signal)!==ds.key)traces.delete(tid);
          colorIndex=traces.size;
        }
        setWindow(...bounds(ds.key));
        renderDatasets();renderList();renderLegend();paint();
        if(!isOp&&!traces.size&&manualSignals){
          const pool=(catalog?.signals||[]).filter(s=>s.status==='available'&&datasetKeyFor(s)===ds.key);
          const pick=pool.find(s=>/\b(?:loopgain|vout|out|vo)\b/i.test(s.psf_name||s.label||''))||pool.find(s=>s.quantity==='voltage')||pool[0];
          if(pick)void add(pick);
        }
      };
      box.append(b);
    }
  }
  function renderList(){
    renderDatasets();
    const list=$('.wf-list');list.replaceChildren();
    const pool=(catalog?.signals||[]).filter(s=>!activeDataset||datasetKeyFor(s)===activeDataset);
    $('[data-action=add-all]').hidden=!manualSignals;$('[data-action=add-all]').disabled=!manualSignals||!pool.some(s=>s.status==='available'&&!['dc_op','dcop','op'].includes(String(s.analysis||'').toLowerCase()));
    const q=$('.wf-search').value.toLowerCase();
    for(const signal of pool){if(!signal.label.toLowerCase().includes(q))continue;const b=document.createElement('button');b.type='button';b.dataset.signalId=signal.id;b.textContent=`${signal.label} · ${signal.unit||'待提取'}`;b.title=signal.psf_name;b.disabled=!manualSignals;b.onclick=()=>signal.status==='available'?void add(signal):status('已在真实 raw catalog 保存，尚未提取；不会自动启动 OCEAN。');list.append(b);}
    if(!list.childElementCount)list.textContent=catalog?'无匹配的已导出信号。':'选择一个运行。';
  }
  function renderLegend(){
    const legend=$('.wf-legend');legend.replaceChildren();for(const [id,t]of traces){const item=document.createElement('span');item.className='wf-trace';item.dataset.trace=id;item.dataset.visible=String(t.visible);
      const dot=document.createElement('span');dot.className='wf-dot';dot.style.background=t.color;
      const toggle=document.createElement('button');toggle.type='button';toggle.textContent=`${t.signal.label} (${t.signal.unit})${t.scale===-1?' ×−1':''}${t.signal.quantity==='current'?' · '+((t.mapping?.polarity||t.signal.polarity)==='into_terminal'?'流入端口':'方向见映射'):''}`;toggle.setAttribute('aria-pressed',String(t.visible));toggle.title=t.mapping?.polarity||t.signal.polarity||'PSF导出符号；电流方向未绑定时不推断';toggle.onclick=()=>{t.visible=!t.visible;renderLegend();paint();};
      const remove=document.createElement('button');remove.type='button';remove.textContent='×';remove.setAttribute('aria-label','移除 '+t.signal.label);remove.onclick=()=>{traces.delete(id);void reload();};item.append(dot,toggle,remove);legend.append(item);}
  }
  function renderMeasurements(){
    const container=$('.wf-cursors');container.replaceChildren();const table=document.createElement('table');const head=table.createTHead().insertRow();
    for(const label of ['信号','A','B','Δt','Δy','方法']){const th=document.createElement('th');th.textContent=label;head.append(th);}
    for(const t of traces.values()){const m=!t.pending&&t.data?.measurement;if(!m)continue;const r=table.insertRow();const a=m.cursors?.a,b=m.cursors?.b;
      for(const text of [t.signal.label,engineering(a?.y===undefined?null:a.y*t.scale,t.signal.unit,5),engineering(b?.y===undefined?null:b.y*t.scale,t.signal.unit,5),engineering(m.delta?.dt,'s',5),engineering(m.delta?.dy===undefined?null:m.delta.dy*t.scale,t.signal.unit,5),labels.measurement||(m.basis==='PSFXL_native_samples'?'PSFXL原始样本 / 线性插值':'OCEAN重采样 CSV / 线性插值')])r.insertCell().textContent=text;}
    container.append(table);
    const counts=[...traces.values()].filter(t=>t.data?.display).map(t=>`${t.signal.label}: ${t.data.display.returned_points}/${t.data.display.input_points}`);
    $('.wf-data-note').textContent=labels.dataNote||`${counts.join(' · ')}${counts.length?' · ':''}显示为窗口 min/max 保峰抽样；游标读取完整 CSV 并明确插值，不使用绘图抽样。原 CSV 已经可能经过 OCEAN 5 ps 插值。`;
  }
  function markPending(){viewGeneration++;let changed=false;for(const t of traces.values()){if(!t.pending)changed=true;t.pending=true;}if(changed)renderMeasurements();paint();}
  function scheduleReload(){
    markPending();status('预览中，实时更新细节…');
    if(activeRead){queuedRefresh=true;return;}
    if(refreshTimer!==null)return;
    refreshTimer=setTimeout(()=>{refreshTimer=null;void reload();},Math.max(0,180-(performance.now()-lastReadAt)));
  }
  async function reload(){
    clearTimeout(refreshTimer);refreshTimer=null;
    if(activeRead){markPending();queuedRefresh=true;return activeRead;}
    const task=readWindow();activeRead=task;
    try{await task;}finally{if(activeRead===task)activeRead=null;if(queuedRefresh&&!disposed){queuedRefresh=false;if(drag?.moved)scheduleReload();else void reload();}}
  }
  async function readWindow(){
    if(!rid||!windowRange)return;const {version,signal}=invalidate();status('读取时间窗…');
    const generation=viewGeneration;lastReadAt=performance.now();for(const t of traces.values())t.pending=true;
    renderMeasurements();paint();
    const entries=[...traces.entries()];
    const results=await Promise.allSettled(entries.map(async([id,t])=>{
      const params={start:windowRange[0],end:windowRange[1],limit:Math.min(4000,Math.max(200,Math.round(plot.clientWidth*2)))};
      if(cursors.a!==null)params.cursor_a=cursors.a;if(cursors.b!==null)params.cursor_b=cursors.b;
      // Revalidate through the adapter, including its bound revision and cursor context.
      const data=await api.waveform(rid,t.signal.id,params,{signal});
      return [id,data];
    }));
    if(!isActive(version))return;
    const current=generation===viewGeneration&&!drag?.moved;
    const errors=[];for(const result of results){if(result.status==='fulfilled'){const [id,data]=result.value;if(traces.has(id)){
      const t=traces.get(id);t.data=data;t.pending=!current;
      if(data?.axis?.unit||data?.axis?.name){
        const aName=String(data.axis.name||activeAxis.name||'time');
        const aUnit=String(data.axis.unit??activeAxis.unit??'s');
        const isLog=LOG_ANALYSES.has(String(t.signal?.analysis||'').toLowerCase())||/freq/i.test(aName)||aUnit==='Hz';
        activeAxis={name:aName,unit:aUnit,isLog};
      }
      const span=d=>d?.points?.length?(d.points.at(-1)[0]-d.points[0][0]):-1;
      if(span(data)>span(t.overview))t.overview=data;
      if(data?.points?.length>=2&&windowRange&&windowRange[0]===0&&windowRange[1]===1&&(data.points[0][0]!==0||data.points.at(-1)[0]!==1)){
        setWindow(data.points[0][0],data.points.at(-1)[0]);
      }
    }}else if(result.reason?.name!=='AbortError')errors.push(result.reason.message);}
    renderLegend();renderMeasurements();paint();status(errors.length?'读取失败：'+errors.join('；'):!current?'预览中，实时更新细节…':traces.size?(labels.loaded||'已加载真实运行数据。'):'点击原理图节点或左侧列表中的信号叠加。');
  }
  async function add(signal,mapping=null){
    const sigAnalysis=String(signal?.analysis||'tran').toLowerCase();
    if(['dc_op','dcop','op'].includes(sigAnalysis)){status('直流工作点请在原理图上开启「DC 标注」查看。');return;}
    const sigDs=datasetKeyFor(signal);
    const existingFirst=[...traces.values()][0];
    if(existingFirst&&datasetKeyFor(existingFirst.signal)!==sigDs){
      traces.clear();
      colorIndex=0;
      activeDataset=sigDs;
      activeAxis=defaultAxisForAnalysis(sigAnalysis);
      setWindow(...bounds(sigDs));
      renderDatasets();renderList();
    }else if(!traces.size){
      activeDataset=sigDs;
      activeAxis=defaultAxisForAnalysis(sigAnalysis);
      if(Array.isArray(signal.domain)&&signal.domain.length===2&&signal.domain[1]>signal.domain[0])setWindow(signal.domain[0],signal.domain[1]);
    }
    const scale=mapping?.scale??1,id=signal.id+':'+scale;
    if(!traces.has(id)){if(traces.size>=maxTraces){status(`最多叠加 ${maxTraces} 条曲线，请移除后继续。`);return;}const slot=colorIndex++;traces.set(id,{signal,mapping,scale,colorSlot:slot,color:traceColor(slot),visible:true,data:null});}
    else traces.get(id).visible=true;
    renderLegend();await reload();
  }
  async function addAll(){
    if(!manualSignals||!catalog||!rid)return;
    const pool=(catalog.signals||[]).filter(s=>s.status==='available'&&(!activeDataset||datasetKeyFor(s)===activeDataset)&&!['dc_op','dcop','op'].includes(String(s.analysis||'').toLowerCase()));
    const available=pool.length?pool:catalog.signals.filter(s=>s.status==='available'&&s.analysis==='tran');
    let skipped=0;
    for(const signal of available){
      const id=signal.id+':1';
      if(traces.has(id)){traces.get(id).visible=true;continue;}
      if(traces.size>=maxTraces){skipped++;continue;}
      const slot=colorIndex++;
      traces.set(id,{signal,mapping:null,scale:1,colorSlot:slot,color:traceColor(slot),visible:true,data:null});
    }
    renderLegend();await reload();
    if(skipped)status(`最多叠加 ${maxTraces} 条；其余 ${skipped} 条请移除已有曲线后选择。`);
  }
  async function setRun(id){
    const {version,signal}=invalidate();rid=id;run.value=id;traces.clear();catalog=null;manifest=null;windowRange=null;colorIndex=0;activeDataset='';activeAxis={name:'time',unit:'s',isLog:false};native.setCatalog(id,null);
    $('.wf-provenance').textContent='';$('.wf-choices').replaceChildren();$('.wf-proposal').hidden=true;renderList();renderLegend();renderMeasurements();paint();banner();
    if(!rid)return;status('读取该运行的信号库存与映射…');
    try{const [c,m]=await Promise.all([api.catalog(id,{signal}),api.mapping(id,{signal})]);if(!isActive(version))return;catalog=c;manifest=m;native.setCatalog(id,c);renderDatasets();const b=bounds(activeDataset);setWindow(...b);
      cursors={a:b[0]+(b[1]-b[0])/3,b:b[0]+2*(b[1]-b[0])/3};$('.wf-a').value=cursors.a;$('.wf-b').value=cursors.b;
      $('.wf-provenance').textContent=labels.provenance||`${id} · source ${c.source_commit} · ${c.csv_sha256?'CSV SHA256 '+c.csv_sha256:'独立保存数据集 '+(c.datasets?.length||0)}`;banner();renderList();paint();status(labels.catalog||'目录为真实导出子集；选择信号开始查看。');lastSelection='';if(followSelection)void acceptContext(context());
    }catch(e){if(isActive(version)&&e.name!=='AbortError')status('目录读取失败：'+e.message);}
  }
  async function refreshRuns(){try{const response=await api.jobs();if(disposed)return;const old=rid;run.replaceChildren(new Option('选择已保存运行',''));for(const j of response.jobs||[])run.add(new Option(`${j.associated_project_id||j.project_id||''} · ${j.configuration||''} · ${j.run_id}`,j.run_id));run.value=old;
    const initial=context()?.run?.runId;if(!rid&&initial&&[...run.options].some(o=>o.value===initial))await setRun(initial);
  }catch(e){if(!disposed)status('运行列表读取失败：'+e.message);}}
  async function acceptContext(ctx){
    if(disposed)return;banner();const nextRun=ctx?.run?.runId;
    if(nextRun&&nextRun!==lastContextRun){lastContextRun=nextRun;if(nextRun!==rid){void setRun(nextRun);return;}}
    const guardKey=JSON.stringify(context());
    const key=JSON.stringify([ctx?.selection,ctx?.file?.currentTextSha256,ctx?.file?.dirty,ctx?.geometry,ctx?.project?.sourceCommit,rid]);if(key===lastSelection)return;lastSelection=key;
    $('.wf-choices').replaceChildren();$('.wf-proposal').hidden=true;
    if(!catalog||!ctx?.selection)return;
    if(!probeAllowed(ctx)){status('探针已退出或选择已过期；请在主窗口重新选择。');return;}
    const result=resolveSelection(manifest,ctx,catalog);
    if(result.status==='resolved'){await add(result.signal,result.mapping);return;}
    if(['source_mismatch','geometry_mismatch'].includes(result.status))invalidate();
    status(result.message);const choices=$('.wf-choices');
    for(const item of result.choices||[]){const b=document.createElement('button');const x=item.selector;b.textContent=[x.occurrence_path.length?x.occurrence_path.join(' / '):'(top)',x.name,x.terminal_name||'',x.bus_bit??'',item.polarity||''].filter(x=>x!=='').join(' · ');b.onclick=()=>{
      if(!probeAllowed(ctx)||JSON.stringify(context())!==guardKey){status('选择上下文已变化，请重新选择对象。');return;}
      void acceptContext({...ctx,selection:{...ctx.selection,kind:x.kind,occurrencePath:x.occurrence_path,terminalName:x.terminal_name,busBit:x.bus_bit}});
    };choices.append(b);}
    if(result.proposal){$('.wf-proposal').hidden=false;$('.wf-proposal pre').textContent=typeof result.proposal==='string'?result.proposal:JSON.stringify(result.proposal,null,2);}
  }
  function paint(){frames.schedule();}
  function drawRoundRect(c,x,y,w,h,r){
    const rr=Math.min(r,w/2,h/2);
    c.beginPath();c.moveTo(x+rr,y);c.arcTo(x+w,y,x+w,y+h,rr);c.arcTo(x+w,y+h,x,y+h,rr);c.arcTo(x,y+h,x,y,rr);c.arcTo(x,y,x+w,y,rr);c.closePath();
  }
  function draw(){
    const MAX_DIM=8192,MAX_AREA=16777216;
    const rawW=plot.clientWidth,rawH=plot.clientHeight;if(disposed||rawW<1||rawH<1)return;
    const width=Math.min(MAX_DIM,rawW),height=Math.min(MAX_DIM,rawH);
    let dpr=Math.max(1,Math.min(3,Number(globalThis.devicePixelRatio)||1));
    if(width*dpr>MAX_DIM)dpr=Math.min(dpr,MAX_DIM/width);
    if(height*dpr>MAX_DIM)dpr=Math.min(dpr,MAX_DIM/height);
    if((width*dpr)*(height*dpr)>MAX_AREA)dpr*=Math.sqrt(MAX_AREA/((width*dpr)*(height*dpr)));
    const pixelWidth=Math.max(1,Math.round(width*dpr)),pixelHeight=Math.max(1,Math.round(height*dpr));if(plot.width!==pixelWidth)plot.width=pixelWidth;if(plot.height!==pixelHeight)plot.height=pixelHeight;
    const c=plot.getContext('2d');if(!c)return;c.setTransform(pixelWidth/width,0,0,pixelHeight/height,0,0);
    const pal=THEMES[theme];
    const monoFont='11px ui-monospace,SFMono-Regular,Menlo,Consolas,monospace';
    const sansFont='11px -apple-system,BlinkMacSystemFont,"PingFang SC",system-ui,sans-serif';
    c.fillStyle=pal.bg;c.fillRect(0,0,width,height);
    const unitOrder=[];
    for(const t of traces.values()){
      if(!t.visible||!t.data||!(t.data.points.length||t.overview?.points.length))continue;
      const u=t.signal.unit||'V';
      if(!unitOrder.includes(u))unitOrder.push(u);
    }
    const groups=unitOrder.map(unit=>({unit,items:[...traces.values()].filter(t=>t.visible&&(t.signal.unit||'V')===unit&&t.data&&(t.data.points.length||t.overview?.points.length))})).filter(g=>g.items.length);
    if(!groups.length){
      c.font=sansFont;c.fillStyle=pal.emptyInk;c.textAlign='center';c.textBaseline='middle';
      c.fillText(traces.size?'当前时间窗暂无样本 / 正在读取…':'点击原理图节点或左侧信号列表叠加波形',width/2,height/2);
      c.textAlign='start';c.textBaseline='alphabetic';
      return;
    }
    const compactCanvas=height<210||width<520;
    const left=compactCanvas?54:66,right=Math.max(left+24,width-(compactCanvas?10:16));
    plotBounds={left,right};
    const top=compactCanvas?8:12,bottomPad=compactCanvas?20:24,paneGap=groups.length>1?(compactCanvas?12:16):0;
    const availH=Math.max(40,height-top-bottomPad-paneGap*(groups.length-1));
    const paneH=availH/groups.length;
    const useLogX=Boolean(activeAxis.isLog&&windowRange[0]>0&&windowRange[1]>windowRange[0]);
    const xUnit=activeAxis.unit||'s';
    const lx0=useLogX?Math.log10(windowRange[0]):windowRange[0];
    const lx1=useLogX?Math.log10(windowRange[1]):windowRange[1];
    const xSpan=Math.max(1e-30,lx1-lx0);
    const xMap=vx=>{
      const v=useLogX?Math.log10(Math.max(1e-30,vx)):vx;
      return left+(v-lx0)/xSpan*(right-left);
    };
    const xTicks=useLogX?logTicks(windowRange[0],windowRange[1]).major:niceTicks(windowRange[0],windowRange[1],width<440?4:width<760?6:8);
    const hoverActive=Boolean(hoverPos&&!drag?.moved&&hoverPos.x>=left&&hoverPos.x<=right&&hoverPos.y>=top&&hoverPos.y<=height-bottomPad);
    const hoverRaw=hoverActive?lx0+(hoverPos.x-left)/Math.max(1,right-left)*xSpan:null;
    const hoverT=hoverRaw===null?null:(useLogX?(10**hoverRaw):hoverRaw);
    const hoverReadings=[];

    groups.forEach((g,gi)=>{
      let low=Infinity,high=-Infinity;const vectors=new Map();
      for(const t of g.items){
        // Keep a wider overview while new detail catches up; never erase curves to load.
        const [a,b]=windowRange,domain=t.signal.domain||[a,b],lo=Math.max(a,domain[0]),hi=Math.min(b,domain[1]);
        const covers=data=>data?.points?.length&&data.points[0][0]<=lo&&data.points.at(-1)[0]>=hi;
        const data=!covers(t.data)&&covers(t.overview)?t.overview:t.data;
        const key=JSON.stringify([windowRange,width,useLogX]);let cached=drawCache.get(data);
        if(cached?.key!==key){cached={key,points:displayEnvelope(data.points,...windowRange,Math.max(1,Math.min(1800,Math.round(right-left))),{logX:useLogX})};drawCache.set(data,cached);}
        vectors.set(t,cached.points);
        for(const p of cached.points){low=Math.min(low,p[1]*t.scale);high=Math.max(high,p[1]*t.scale);}
      }
      const y0=top+gi*(paneH+paneGap),y1=y0+Math.max(20,paneH);
      // Crisp plot frame card
      drawRoundRect(c,left,y0,right-left,y1-y0,6);
      c.fillStyle=pal.plotBg;c.fill();
      c.strokeStyle=pal.frame;c.lineWidth=1;c.stroke();

      if(!Number.isFinite(low)||!Number.isFinite(high)){
        c.font=sansFont;c.fillStyle=pal.emptyInk;c.textAlign='center';c.textBaseline='middle';
        c.fillText('此时间段暂无数据 · 按 F 返回全部范围',(left+right)/2,(y0+y1)/2);
        c.textAlign='start';c.textBaseline='alphabetic';
        return;
      }
      const rawSpan=high-low;
      const pad=(rawSpan||Math.abs(high)*0.12||1)*0.10;
      const dLow=low-pad,dHigh=high+pad;
      const yTicks=niceTicks(dLow,dHigh,paneH<120?3:paneH<220?5:6);
      const yMap=v=>y1-(v-dLow)/(dHigh-dLow)*(y1-y0);

      // Horizontal gridlines & crisp right-aligned Y-axis engineering ticks
      c.font=monoFont;c.textAlign='right';c.textBaseline='middle';
      for(const v of yTicks){
        const py=Math.round(yMap(v))+0.5;
        if(py<y0+3||py>y1-3)continue;
        c.strokeStyle=v===0?pal.zero:pal.grid;
        c.lineWidth=1;
        c.beginPath();c.moveTo(left+1,py);c.lineTo(right-1,py);c.stroke();
        c.fillStyle=pal.axisText;
        c.fillText(engineering(v,g.unit,3),left-8,py);
      }

      // Vertical gridlines & bottom X-axis ticks (drawn under last pane)
      c.textAlign='center';c.textBaseline='top';
      let lastLabelRight=-Infinity;
      for(const vx of xTicks){
        const px=Math.round(xMap(vx))+0.5;
        if(px<left+1||px>right-1)continue;
        c.strokeStyle=pal.grid;c.lineWidth=1;
        c.beginPath();c.moveTo(px,y0+1);c.lineTo(px,y1-1);c.stroke();
        if(gi===groups.length-1){
          const txt=engineering(vx,xUnit,3);
          const tw=c.measureText(txt).width;
          const cx=Math.max(left+tw/2,Math.min(right-tw/2,px));
          if(cx-tw/2>lastLabelRight+10){
            c.fillStyle=pal.axisText;
            c.fillText(txt,cx,y1+7);
            lastLabelRight=cx+tw/2;
          }
        }
      }
      c.textAlign='start';c.textBaseline='alphabetic';

      // Traces clipped cleanly inside the rounded frame
      c.save();
      drawRoundRect(c,left+1,y0+1,Math.max(1,right-left-2),Math.max(1,y1-y0-2),5);
      c.clip();
      const useFill=g.items.length<=2;
      for(const t of g.items){
        const pts=vectors.get(t);if(!pts?.length)continue;
        if(useFill&&pts.length>=2){
          const grad=c.createLinearGradient(0,y0,0,y1);
          grad.addColorStop(0,hexToRgba(t.color,pal.areaAlpha));
          grad.addColorStop(1,hexToRgba(t.color,0));
          c.fillStyle=grad;
          c.beginPath();
          c.moveTo(xMap(pts[0][0]),y1);
          for(let i=0;i<pts.length;i++)c.lineTo(xMap(pts[i][0]),yMap(pts[i][1]*t.scale));
          c.lineTo(xMap(pts[pts.length-1][0]),y1);
          c.closePath();c.fill();
        }
        c.strokeStyle=t.color;c.lineWidth=2;c.lineJoin='round';c.lineCap='round';
        c.beginPath();
        for(let i=0;i<pts.length;i++){
          const px=xMap(pts[i][0]),py=yMap(pts[i][1]*t.scale);
          if(i)c.lineTo(px,py);else c.moveTo(px,py);
        }
        c.stroke();
      }

      // Cursors A / B with crisp pill tags
      const drawnCursors={};
      for(const [name,value]of Object.entries(cursors)){
        if(value===null)continue;
        const cx=xMap(value);
        if(cx<left-1||cx>right+1)continue;
        drawnCursors[name]=cx;
        const col=name==='a'?pal.cursorA:pal.cursorB;
        c.strokeStyle=col;c.lineWidth=1.25;c.setLineDash([4,3]);
        c.beginPath();c.moveTo(cx,y0);c.lineTo(cx,y1);c.stroke();c.setLineDash([]);
        if(gi===0){
          const badgeW=16,badgeH=15,bx=Math.max(left+4,Math.min(right-badgeW-4,cx-badgeW/2)),by=y0+5;
          drawRoundRect(c,bx,by,badgeW,badgeH,4);c.fillStyle=col;c.fill();
          c.font='600 10px -apple-system,BlinkMacSystemFont,system-ui,sans-serif';
          c.fillStyle=pal.cursorText;c.textAlign='center';c.textBaseline='middle';
          c.fillText(name.toUpperCase(),bx+badgeW/2,by+badgeH/2+0.5);
          c.textAlign='start';c.textBaseline='alphabetic';
        }
      }

      // Expanded inline Δx badge between A and B cursors when there is room
      if(gi===0&&!compactCanvas&&Number.isFinite(drawnCursors.a)&&Number.isFinite(drawnCursors.b)&&Math.abs(drawnCursors.b-drawnCursors.a)>96){
        const dtText=(xUnit==='Hz'?'Δf ':'Δt ')+engineering(cursors.b-cursors.a,xUnit,4);
        c.font='600 10.5px ui-monospace,SFMono-Regular,Menlo,Consolas,monospace';
        const tw=c.measureText(dtText).width+14,bh=18;
        const mx=(drawnCursors.a+drawnCursors.b)/2,bx=Math.max(left+28,Math.min(right-tw-8,mx-tw/2)),by=y0+5;
        drawRoundRect(c,bx,by,tw,bh,9);c.fillStyle=pal.deltaBg;c.fill();c.strokeStyle=pal.deltaBorder;c.lineWidth=1;c.stroke();
        c.fillStyle=pal.deltaInk;c.textAlign='center';c.textBaseline='middle';
        c.fillText(dtText,bx+tw/2,by+bh/2+0.5);
        c.textAlign='start';c.textBaseline='alphabetic';
      }

      // Interactive hover tracker & dots on each curve
      if(hoverActive&&hoverT!==null){
        const hx=xMap(hoverT);
        c.strokeStyle=pal.hoverLine;c.lineWidth=1;c.setLineDash([2,3]);
        c.beginPath();c.moveTo(hx,y0);c.lineTo(hx,y1);c.stroke();c.setLineDash([]);
        for(const t of g.items){
          const val=sampleAtTime(vectors.get(t),hoverT);
          if(val===null)continue;
          const scaled=val*t.scale,py=yMap(scaled);
          hoverReadings.push({label:t.signal.label,value:engineering(scaled,t.signal.unit,4),color:t.color});
          c.beginPath();c.arc(hx,py,4.2,0,Math.PI*2);c.fillStyle=pal.plotBg;c.fill();
          c.beginPath();c.arc(hx,py,3,0,Math.PI*2);c.fillStyle=t.color;c.fill();
        }
      }

      // Subtle unit badge inside top-left of pane
      const unitW=20,unitH=16;
      drawRoundRect(c,left+7,y0+6,unitW,unitH,4);
      c.fillStyle=pal.unitBg;c.fill();c.strokeStyle=pal.unitBorder;c.lineWidth=1;c.stroke();
      c.font='600 10px ui-monospace,SFMono-Regular,Menlo,Consolas,monospace';
      c.fillStyle=pal.unitInk;c.textAlign='center';c.textBaseline='middle';
      c.fillText(g.unit,left+7+unitW/2,y0+6+unitH/2+0.5);
      c.textAlign='start';c.textBaseline='alphabetic';
      c.restore();
    });

    // Floating glass hover readout tooltip
    if(hoverActive&&hoverReadings.length){
      const xPrefix=xUnit==='Hz'?'f = ':xUnit==='s'?'t = ':'x = ';
      const lines=[{text:xPrefix+engineering(hoverT,xUnit,4),color:null},...hoverReadings.slice(0,5).map(r=>({text:`${r.label}: ${r.value}`,color:r.color}))];
      c.font=monoFont;
      const padX=9,padY=7,rowH=15;
      const boxW=Math.min(260,Math.max(...lines.map(l=>c.measureText(l.text).width+(l.color?14:0)))+padX*2);
      const boxH=lines.length*rowH+padY*2-2;
      let tx=hoverPos.x+14,ty=Math.max(top+6,Math.min(height-bottomPad-boxH-6,hoverPos.y-boxH/2));
      if(tx+boxW>right-4)tx=Math.max(left+4,hoverPos.x-boxW-14);
      drawRoundRect(c,tx,ty,boxW,boxH,7);
      c.fillStyle=pal.tooltipBg;c.fill();c.strokeStyle=pal.tooltipBorder;c.lineWidth=1;c.stroke();
      lines.forEach((line,idx)=>{
        const ry=ty+padY+idx*rowH+rowH/2-1;
        if(line.color){
          c.beginPath();c.arc(tx+padX+3.5,ry,3.2,0,Math.PI*2);c.fillStyle=line.color;c.fill();
          c.fillStyle=pal.tooltipInk;c.textBaseline='middle';
          c.fillText(line.text,tx+padX+12,ry);
        }else{
          c.fillStyle=pal.tooltipMuted;c.textBaseline='middle';
          c.fillText(line.text,tx+padX,ry);
        }
      });
      c.textBaseline='alphabetic';
    }

    if(drag?.mode==='zoom'&&drag.moved){
      const x0=Math.min(drag.localX,drag.currentX),x1=Math.max(drag.localX,drag.currentX);
      c.fillStyle=pal.zoomFill;c.fillRect(x0,top,x1-x0,height-top-bottomPad);
      c.strokeStyle=pal.zoomStroke;c.lineWidth=1;c.strokeRect(x0+0.5,top+0.5,x1-x0,height-top-bottomPad-1);
    }
    if([...traces.values()].some(t=>t.pending)){
      const label='更新细节…';c.font=sansFont;const pw=c.measureText(label).width+14,px=Math.max(left+32,right-pw-6),py=top+6;
      drawRoundRect(c,px,py,pw,18,9);c.fillStyle=pal.pendingBg;c.fill();c.strokeStyle=pal.frame;c.lineWidth=1;c.stroke();
      c.fillStyle=pal.pendingInk;c.textAlign='center';c.textBaseline='middle';c.fillText(label,px+pw/2,py+9.5);
      c.textAlign='start';c.textBaseline='alphabetic';
    }
  }
  function zoom(factor,anchor=.5){if(!windowRange)return;const [a,b]=windowRange,w=(b-a)*factor,x=a+(b-a)*anchor;if(w<Number.EPSILON*Math.max(Math.abs(x),1e-18))return;if(setWindow(x-w*anchor,x+w*(1-anchor)))scheduleReload();}
  let drag=null,interaction='pan';
  function setInteraction(mode){if(!['pan','zoom'].includes(mode))return;const moved=drag?.moved;interaction=mode;drag=null;plot.dataset.interaction=mode;paint();if(moved)void reload();}
  const fraction=x=>Math.max(0,Math.min(1,(x-plotBounds.left)/Math.max(1,plotBounds.right-plotBounds.left)));
  on(plot,'pointerdown',e=>{if(!windowRange||e.button!==0)return;clearTimeout(refreshTimer);refreshTimer=null;queuedRefresh=false;viewGeneration++;plot.focus({preventScroll:true});plot.setPointerCapture(e.pointerId);const rect=plot.getBoundingClientRect();const x=e.clientX-rect.left;hoverPos=null;drag={x:e.clientX,localX:x,currentX:x,start:[...windowRange],moved:false,mode:interaction};});
  on(plot,'pointermove',e=>{
    const rect=plot.getBoundingClientRect();const lx=e.clientX-rect.left,ly=e.clientY-rect.top;
    if(!drag){hoverPos={x:lx,y:ly};paint();return;}
    const dx=e.clientX-drag.x;if(Math.abs(dx)>4&&!drag.moved){drag.moved=true;markPending();}drag.currentX=lx;
    if(drag.moved){if(drag.mode==='pan'){const dt=dx/Math.max(1,plotBounds.right-plotBounds.left)*(drag.start[1]-drag.start[0]);setWindow(drag.start[0]-dt,drag.start[1]-dt);scheduleReload();}paint();}
  });
  on(plot,'pointerleave',()=>{if(hoverPos){hoverPos=null;paint();}});
  on(plot,'pointerup',e=>{if(!drag)return;const d=drag;drag=null;if(d.moved){if(d.mode==='zoom'){const span=d.start[1]-d.start[0],a=fraction(Math.min(d.localX,d.currentX)),b=fraction(Math.max(d.localX,d.currentX));if(a<b)setWindow(d.start[0]+a*span,d.start[0]+b*span);setInteraction('pan');}void reload();return;}const f=fraction(e.clientX-plot.getBoundingClientRect().left);const k=$('.wf-cursor-mode').value.toLowerCase();cursors[k]=windowRange[0]+f*(windowRange[1]-windowRange[0]);$('.wf-'+k).value=cursors[k];void reload();});
  on(plot,'pointercancel',()=>{const moved=drag?.moved;drag=null;if(moved)scheduleReload();});
  on(plot,'wheel',e=>{if(!windowRange)return;e.preventDefault();zoom(e.deltaY<0?.8:1.25,fraction(e.offsetX));},{passive:false});
  on(plot,'keydown',e=>{if(!windowRange)return;if(['+','=','-','f','F','ArrowLeft','ArrowRight'].includes(e.key))e.preventDefault();if(['+','='].includes(e.key))zoom(.8);else if(e.key==='-')zoom(1.25);else if(e.key.toLowerCase()==='f'){setWindow(...bounds());void reload();}else if(['ArrowLeft','ArrowRight'].includes(e.key)){const dt=(windowRange[1]-windowRange[0])*.2*(e.key==='ArrowLeft'?-1:1);setWindow(windowRange[0]+dt,windowRange[1]+dt);scheduleReload();}});
  on(run,'change',()=>{if(!managedRun)void setRun(run.value);});on($('.wf-search'),'input',renderList);
  on(root,'click',e=>{const action=e.target.closest('[data-action]')?.dataset.action;if(!action)return;
    if(action==='add-all')void addAll();else if(action==='refresh')void refreshRuns();else if(action==='fit'){setWindow(...bounds());void reload();}else if(action==='zoom-in')zoom(.8);else if(action==='zoom-out')zoom(1.25);else if(action==='window'){if(setWindow(Number($('.wf-start').value),Number($('.wf-end').value)))void reload();}else if(action==='measure'){const a=$('.wf-a').value,b=$('.wf-b').value;if(a===''||b===''||!Number.isFinite(Number(a))||!Number.isFinite(Number(b))){status('游标必须为有限秒数。');return;}cursors={a:Number(a),b:Number(b)};void reload();}else if(action==='cancel'){invalidate();for(const t of traces.values())t.data=null;renderMeasurements();paint();status('已取消本地读取；未取消或启动仿真。');}});
  const resize=new ResizeObserver(paint);resize.observe(plot);const unsubscribe=contextAdapter.subscribe(ctx=>{
    if(followSelection){void acceptContext(ctx||context());return;}
    // Controlled consumers update identity/freshness without interpreting ordinary selection as a probe.
    banner();if(catalog)invalidate();lastSelection='';$('.wf-choices').replaceChildren();$('.wf-proposal').hidden=true;
    const f=freshness(manifest,ctx||context());if(!f.ok)status(f.message);
  });
  banner();renderList();paint();void refreshRuns();
  return {setRun,refreshRuns,setInteraction,setTheme,getTheme:()=>theme,paint,
    async probe(ctx=context()){
      if(disposed||JSON.stringify(ctx)!==JSON.stringify(context())||!probeAllowed(ctx))return false;
      lastSelection='';await acceptContext(ctx);return !disposed;
    },
    destroy(){disposed=true;invalidate();native.destroy();frames.dispose();unsubscribe?.();resize.disconnect();listeners.forEach(f=>f());root.replaceChildren();},
    snapshot(){return {runId:rid,traceCount:traces.size,window:windowRange,cursors,theme,signals:[...traces.values()].map(t=>({id:t.signal.id,label:t.signal.label,visible:t.visible,loaded:!!t.data&&!t.pending})),state:$('.wf-banner').dataset.state};}};
}
