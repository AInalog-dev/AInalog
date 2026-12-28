// Shared post-import schematic workflow for both Studio and Demo:
// 1. Automatically lays out & routes plain (coordinate-free) Spectre/SPICE netlists via
//    the vendored official RNL 0.6.7 WASM solver (in a non-blocking Web Worker).
// 2. Preserves Cadence Virtuoso OpenAccess coordinates verbatim without Agent involvement.
// 3. Offers one-click Agent layout optimization, local .scs export, browser snapshot
//    persistence, and permanent saving into the Git-backed ChipDock circuit library.
import {wireSource} from './reference-source.js';
import {buildImportedRnlSource} from './project-import.js';
import {autoLayoutNetlist} from './rnl-autolayout/client.js';
import {
  buildAgentLayoutPrompt,
  detectNetlistDialect,
  hasAuthoredRnlGeometry,
  needsAutoLayout,
} from './rnl-autolayout/prepare.js';
import {avoidSharedSubcircuitCellId} from './netlist-split.js';

const STORAGE_KEY='chipdock.lastImportedProject.v1';
const MAX_PERSISTED_BYTES=768*1024;
const PRIVATE_PATH_RE=/(?:\/(?:Users|home)\/[^/\s"'`]+(?:\/[^\s"'`;]*)?|[A-Za-z]:[\\/](?:Users|Documents and Settings)[\\/][^\\/\s"'`]+(?:[\\/][^\s"'`;]*)?)/gi;

export function hasPrivatePaths(text=''){
  PRIVATE_PATH_RE.lastIndex=0;
  return PRIVATE_PATH_RE.test(String(text||''));
}

/**
 * Redact absolute remote `/home/...` or `/Users/...` lines when the user explicitly
 * saves an exported schematic into a public Git-tracked ChipDock library.
 */
export function sanitizeForPublicLibrary(text=''){
  return String(text||'')
    .split(/\r?\n/)
    .map(line=>{
      PRIVATE_PATH_RE.lastIndex=0;
      if(!PRIVATE_PATH_RE.test(line))return line;
      if(/^\s*(?:\.?include|ahdl_include|\.lib)\b/i.test(line)){
        return '// [redacted remote server include for library storage]';
      }
      return line.replace(PRIVATE_PATH_RE,'<remote-path>');
    })
    .join('\n');
}

function redactPrivateValue(value){
  if(typeof value==='string'){
    PRIVATE_PATH_RE.lastIndex=0;
    return value.replace(PRIVATE_PATH_RE,'<remote-path>');
  }
  if(Array.isArray(value))return value.map(redactPrivateValue);
  if(value&&typeof value==='object'){
    return Object.fromEntries(Object.entries(value).map(([k,v])=>[k,redactPrivateValue(v)]));
  }
  return value;
}

export function inferImportedCellKind(imp,netlistText=''){
  const text=String(netlistText||imp?.text||'');
  if(imp?.wrappedAsSubckt)return 'circuit';
  if(imp?.maestroApplied)return 'testbench';
  const hasSubckt=/^\s*\.?subckt\s+/im.test(text);
  if(!hasSubckt){
    const hasStimulus=/\b(?:vsource|isource|port|vdc|idc|vsin|vpulse|ipulse|vpwl|ipwl|iprobe)\b/i.test(text);
    const hasAnalysis=/^\s*(?:\.(?:tran|dc|ac|noise|stb)\b|\S+\s+(?:tran|dc|ac|stb|noise|sp|pss|pac|pnoise)\b)/im.test(text);
    if(hasStimulus||hasAnalysis)return 'testbench';
  }
  return 'circuit';
}

export function detectExternalModelDeps(imp,rawText=''){
  const found=[];
  const seen=new Set();
  const add=(path,section='',directive='include')=>{
    const p=String(path||'').trim();
    const s=String(section||'').trim();
    if(!p)return;
    const key=`${p}\0${s}`;
    if(seen.has(key))return;
    seen.add(key);
    found.push({path:p,section:s,directive});
  };
  for(const item of (Array.isArray(imp?.externalModelIncludes)?imp.externalModelIncludes:[])){
    if(item&&typeof item==='object'&&item.path)add(item.path,item.section||'',item.directive||'include');
  }
  for(const item of (Array.isArray(imp?.maestroConfig?.model_files)?imp.maestroConfig.model_files:[])){
    if(item&&typeof item==='object'&&item.path)add(item.path,item.section||'','include');
  }
  const incRe=/^\s*(include|ahdl_include|\.include|\.inc|\.lib)\s+(?:"([^"]+)"|'([^']+)'|([^\s;]+))(?:\s+(.*))?$/i;
  const secRe=/\bsection\s*=\s*([^\s;]+)/i;
  for(const line of String(rawText||'').split(/\r?\n/)){
    const stripped=line.split('//')[0].trim();
    if(!stripped||stripped.startsWith('*'))continue;
    const m=incRe.exec(stripped);
    if(!m)continue;
    const dir=m[1].toLowerCase();
    const ref=(m[2]||m[3]||m[4]||'').trim();
    const rest=(m[5]||'').trim();
    const secM=secRe.exec(rest);
    const sec=secM?secM[1].trim():(dir==='.lib'&&rest?rest.split(/\s+/)[0]:'');
    const isAbs=/^(?:\/|~|\$|[A-Za-z]:[\\/])/.test(ref);
    const isPdkSec=Boolean(sec)&&!ref.startsWith('cells/');
    if(isAbs||isPdkSec)add(ref,sec,dir);
  }
  return found;
}

export function buildSanitizedSimulationView(imp,externalDeps=[]){
  const hasMaestro=Boolean(imp?.maestroConfig&&typeof imp.maestroConfig==='object');
  const deps=Array.isArray(externalDeps)?externalDeps:[];
  if(!hasMaestro&&!deps.length)return null;
  const payload={
    schema:'chipdock.virtuoso-simulation.v1',
    source:{
      lib:String(imp?.libName||''),
      cell:String(imp?.cellName||imp?.name||''),
      view:String(imp?.viewName||'schematic'),
    },
    maestro_applied:Boolean(imp?.maestroApplied),
    requires_external_models:deps.length>0,
    external_model_includes:redactPrivateValue(deps),
    sibling_views:Array.isArray(imp?.siblingViews)?imp.siblingViews:[],
    ...(hasMaestro?{maestro_config:redactPrivateValue(imp.maestroConfig)}:{}),
  };
  return JSON.stringify(payload,null,2)+'\n';
}

export function sanitizeCellId(raw=''){
  const base=String(raw||'')
    .replace(/\.[^.]+$/,'')
    .replace(/[^A-Za-z0-9_.-]+/g,'_')
    .replace(/^[^A-Za-z0-9]+/,'')
    .slice(0,96);
  return base||'imported_circuit';
}

function importedInputs(project,text){
  if(!project.rnlSnapshot||!project.entryPath)return {netlist_text:text,support_files:project.supportFiles||{}};
  return wireSource({path:project.entryPath,rawSnapshot:{...project.rnlSnapshot,[project.entryPath]:text}});
}

export function saveImportedSnapshot(project){
  try{
    if(!project||typeof project.text!=='string'||typeof localStorage==='undefined')return false;
    const rawBytes=new TextEncoder().encode(project.text).byteLength;
    if(rawBytes>MAX_PERSISTED_BYTES)return false;
    const inputs=importedInputs(project,project.text);
    const payload={
      savedAt:new Date().toISOString(),
      origin:project.origin||'local',
      projectName:project.name||project.projectName||project.fileName||'circuit',
      libName:project.libName||'',
      cellName:project.cellName||'',
      fileName:project.fileName||'circuit.scs',
      text:inputs.netlist_text,
      supportFiles:inputs.support_files,
      sshTarget:project.sshTarget||null,
      remotePath:project.remotePath||null,
      fromSchematic:Boolean(project.fromSchematic),
      rnlApplied:Boolean(project.rnlApplied),
      rnlStats:project.rnlStats||null,
      maestroApplied:Boolean(project.maestroApplied),
      maestroConfig:project.maestroConfig||null,
      wrappedAsSubckt:Boolean(project.wrappedAsSubckt),
      topTerminals:Array.isArray(project.topTerminals)?project.topTerminals:[],
      externalModelIncludes:Array.isArray(project.externalModelIncludes)?project.externalModelIncludes:[],
      verilogaText:typeof project.verilogaText==='string'?project.verilogaText:null,
      siblingViews:Array.isArray(project.siblingViews)?project.siblingViews:[],
      autoLayoutApplied:Boolean(project.autoLayoutApplied),
      autoLayoutStats:project.autoLayoutStats||null,
    };
    const serialized=JSON.stringify(payload);
    if(serialized.length>MAX_PERSISTED_BYTES*1.4)return false;
    localStorage.setItem(STORAGE_KEY,serialized);
    return true;
  }catch{
    return false;
  }
}

export function loadImportedSnapshot(){
  try{
    if(typeof localStorage==='undefined')return null;
    const raw=localStorage.getItem(STORAGE_KEY);
    if(!raw)return null;
    const parsed=JSON.parse(raw);
    if(!parsed||typeof parsed.text!=='string'||!parsed.text.trim())return null;
    return parsed;
  }catch{
    return null;
  }
}

export function clearImportedSnapshot(){
  try{if(typeof localStorage!=='undefined')localStorage.removeItem(STORAGE_KEY);}catch{}
}

export function downloadRnlFile(fileName,text){
  const name=String(fileName||'circuit.scs').replace(/[\\/:*?"<>|]+/g,'_');
  const blob=new Blob([String(text||'')],{type:'text/plain;charset=utf-8'});
  const url=URL.createObjectURL(blob);
  const a=document.createElement('a');
  a.href=url;
  a.download=name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
}

/**
 * Inspect an opened imported schematic and automatically run the vendored RNL WASM
 * solver ONLY when the netlist has no authored/Virtuoso coordinates.
 * Virtuoso exports with `rnlApplied === true` ALWAYS keep exact OA coordinates verbatim.
 */
export async function resolveImportedSchematic({
  payload,
  doc,
  rnlSource,
  openRnlSource,
  setStatus=()=>{},
  notify=()=>{},
  signal=null,
  solverOverride=null,
}={}){
  const text=String(payload?.text||'');
  const fileName=payload?.fileName||payload?.entryPath||'circuit.scs';

  // 1. Virtuoso OA coordinates preserved -> NEVER overwrite with auto-layout!
  if(payload?.fromSchematic&&payload?.rnlApplied){
    return {
      mode:'virtuoso',
      text,
      rnlSource,
      rnlSnapshot:rnlSource?.rawSnapshot||rnlSource?.snapshot||null,
      supportFiles:payload.supportFiles||{},
      autoLayoutApplied:false,
      autoLayoutStats:null,
      error:null,
    };
  }

  // 2. Authored RNL geometry already present -> keep verbatim!
  // Agent drafts must round-trip without synthesizing placement in the saved source.
  const authored=hasAuthoredRnlGeometry(text);
  const draft=payload?.iterationDraft===true&&!authored;
  if(draft||authored||!needsAutoLayout(doc,text)){
    return {
      mode:draft?'draft':'authored',
      text,
      rnlSource,
      rnlSnapshot:rnlSource?.rawSnapshot||rnlSource?.snapshot||null,
      supportFiles:payload?.supportFiles||{},
      autoLayoutApplied:false,
      autoLayoutStats:null,
      error:null,
    };
  }

  // 3. Plain/unplaced netlist (or Virtuoso export whose remote OA dump was unavailable)
  const fromVirtuosoFallback=Boolean(payload?.fromSchematic&&!payload?.rnlApplied);
  if(fromVirtuosoFallback){
    const warn=Array.isArray(payload?.warnings)&&payload.warnings.length
      ? `（${payload.warnings[0]}）`
      : '';
    notify(`未能从远端 Virtuoso 提取原图坐标${warn}，正在用内置 RNL Solver 自动生成原理图…`,{kind:'warning'});
  }
  setStatus('正在使用内置 RNL WASM Solver 自动布局与布线（首次加载约 1–2 秒）…');

  const solved=await autoLayoutNetlist({
    entryPath:payload?.entryPath||fileName,
    fileName,
    text,
    supportFiles:payload?.supportFiles||{},
    rnlSnapshot:rnlSource?.rawSnapshot||rnlSource?.snapshot||payload?.rnlSnapshot||null,
    dialect:detectNetlistDialect(fileName,text),
    layout:'lines',
    seconds:6,
    timeall:10,
    signal,
    solverOverride,
    onProgress:ev=>{
      if(ev?.phase==='download')setStatus('正在下载内置 RNL Solver 模块…');
      else if(ev?.phase==='compile')setStatus('正在初始化 RNL Solver WASM…');
      else if(ev?.event==='level_start'&&ev?.title)setStatus(`正在自动布局与布线：${ev.title}…`);
    },
  });

  if(!solved.ok){
    return {
      mode:'autolayout_failed',
      text,
      rnlSource,
      rnlSnapshot:rnlSource?.rawSnapshot||rnlSource?.snapshot||null,
      supportFiles:payload?.supportFiles||{},
      autoLayoutApplied:false,
      autoLayoutStats:null,
      fromVirtuosoFallback,
      error:solved.error||'RNL Solver 自动布局失败',
    };
  }

  const nextSupport={...(payload?.supportFiles||{})};
  const cleanEntry=String(payload?.entryPath||fileName).replace(/^\/+/,'');
  const baseDir=cleanEntry.includes('/')?cleanEntry.slice(0,cleanEntry.lastIndexOf('/')+1):'';
  for(const rel of Object.keys(nextSupport)){
    const cleanRel=String(rel).replace(/^\/+/,'');
    const fullKey='/'+baseDir+cleanRel;
    const rootKey='/'+cleanRel;
    if(Object.hasOwn(solved.files,fullKey))nextSupport[rel]=solved.files[fullKey];
    else if(Object.hasOwn(solved.files,rootKey))nextSupport[rel]=solved.files[rootKey];
  }

  const nextSource=buildImportedRnlSource({
    entryPath:payload?.entryPath||fileName,
    fileName,
    text:solved.text,
    supportFiles:nextSupport,
    rnlSnapshot:solved.rnlSnapshot,
  });

  if(typeof openRnlSource==='function'){
    await openRnlSource(nextSource);
  }

  return {
    mode:'autolayout',
    text:solved.text,
    rnlSource:nextSource,
    rnlSnapshot:nextSource.rawSnapshot||nextSource.snapshot,
    supportFiles:nextSupport,
    autoLayoutApplied:true,
    autoLayoutStats:solved.stats,
    layout:solved.layout,
    durationMs:solved.durationMs,
    fromVirtuosoFallback,
    error:null,
  };
}

/**
 * Mount compact action controls inside `.studio-provenance` whenever an imported
 * schematic is active: re-layout, ask Agent to refine drawing, download .scs,
 * and save permanently to the Git-backed ChipDock library.
 */
export function mountImportedLayoutActions({
  getProvenance=()=>document.getElementById('studio-provenance'),
  getImported=()=>null,
  getCurrentText=()=>'',
  onRelayout=null,
  onAskAgent=null,
  onSavedToLibrary=null,
  libraryBridge=null,
  getLibraries=()=>[],
  notify=()=>{},
}={}){
  let wrap=null;
  let badge=null;
  let layoutSelect=null;
  let relayoutBtn=null;
  let agentBtn=null;
  let downloadBtn=null;
  let saveLibBtn=null;
  let busy=false;
  let destroyed=false;
  let saveDialog=null;

  function ensureDom(){
    const provenance=getProvenance();
    if(!provenance)return false;
    if(wrap&&wrap.isConnected)return true;
    wrap=document.createElement('div');
    wrap.className='cg-import-actions';
    wrap.hidden=true;

    badge=document.createElement('span');
    badge.className='cg-import-origin-badge';

    layoutSelect=document.createElement('select');
    layoutSelect.className='cg-import-layout-select';
    layoutSelect.setAttribute('aria-label','RNL 自动布局模式');
    for(const [val,label] of [['lines','连线流 (lines)'],['rows','分层行 (rows)'],['tree','分组树 (tree)']]){
      const opt=document.createElement('option');
      opt.value=val;opt.textContent=label;
      layoutSelect.append(opt);
    }

    relayoutBtn=document.createElement('button');
    relayoutBtn.type='button';
    relayoutBtn.className='cg-import-act-btn';
    relayoutBtn.textContent='⚡ 自动布局';
    relayoutBtn.title='使用内置 RNL 0.6.7 WASM 求解器自动摆放器件并正交布线（无需 Agent）';
    relayoutBtn.onclick=()=>void triggerRelayout();

    agentBtn=document.createElement('button');
    agentBtn.type='button';
    agentBtn.className='cg-import-act-btn';
    agentBtn.textContent='✨ Agent 优化绘图';
    agentBtn.title='把当前网表与布局上下文发给已连接的 AI Agent 优化原理图排版与符号';
    agentBtn.onclick=()=>void triggerAskAgent();

    downloadBtn=document.createElement('button');
    downloadBtn.type='button';
    downloadBtn.className='cg-import-act-btn';
    downloadBtn.textContent='💾 导出 .scs';
    downloadBtn.title='下载包含完整 @RNL 坐标与连线的 Spectre/SPICE 源文件';
    downloadBtn.onclick=()=>{
      const imp=getImported();
      if(!imp)return;
      const text=getCurrentText()||imp.text||'';
      downloadRnlFile(imp.fileName||'circuit.scs',text);
      notify(`已导出带坐标源码「${imp.fileName||'circuit.scs'}」。`);
    };

    saveLibBtn=document.createElement('button');
    saveLibBtn.type='button';
    saveLibBtn.className='cg-import-act-btn is-primary';
    saveLibBtn.textContent='📚 存入电路库';
    saveLibBtn.title='将带坐标的 RNL 原理图永久保存到本机 AInalog 电路库（Git 管理，无需 Agent）';
    saveLibBtn.onclick=()=>openSaveToLibraryDialog();

    wrap.append(badge,layoutSelect,relayoutBtn,agentBtn,downloadBtn,saveLibBtn);
    const sourceBtn=provenance.querySelector('#studio-source-button');
    if(sourceBtn)provenance.insertBefore(wrap,sourceBtn);
    else provenance.append(wrap);
    return true;
  }

  async function triggerRelayout(){
    if(busy||typeof onRelayout!=='function')return;
    const imp=getImported();
    if(!imp)return;
    if(imp.fromSchematic&&imp.rnlApplied){
      const ok=globalThis.confirm?.('当前原理图已保留 Virtuoso 原图坐标。重新运行自动布局将会覆盖原图坐标，确认继续吗？');
      if(!ok)return;
    }
    busy=true;
    update();
    try{
      await onRelayout({layout:layoutSelect?.value||'lines'});
    }catch(error){
      notify(error?.message||String(error),{kind:'error'});
    }finally{
      busy=false;
      if(!destroyed)update();
    }
  }

  async function triggerAskAgent(){
    if(busy||typeof onAskAgent!=='function')return;
    const imp=getImported();
    if(!imp)return;
    const text=getCurrentText()||imp.text||'';
    const prompt=buildAgentLayoutPrompt({
      fileName:imp.fileName||'circuit.scs',
      text,
      stats:imp.autoLayoutStats||null,
      error:imp.autoLayoutError||'',
      fromVirtuosoFallback:Boolean(imp.fromSchematic&&!imp.rnlApplied),
    });
    await onAskAgent({
      prompt,
      imported:imp,
      text,
    });
  }

  function openSaveToLibraryDialog(){
    const imp=getImported();
    if(!imp)return;
    if(!libraryBridge?.getState?.()?.connected){
      notify('请先点击顶栏连接本机连接器后再保存到本机电路库；也可先点击「💾 导出 .scs」保存到本地文件。',{kind:'warning'});
      return;
    }
    if(saveDialog){try{saveDialog.close();saveDialog.remove();}catch{}saveDialog=null;}
    const {netlist_text:rawText,support_files:dependencies}=importedInputs(imp,getCurrentText()||imp.text||'');
    const containsPrivate=hasPrivatePaths(rawText)||Object.values(dependencies).some(hasPrivatePaths);
    const libs=(getLibraries()||[]).filter(l=>l&&l.id&&l.origin!=='published');

    const dlg=document.createElement('dialog');
    dlg.className='cg-import-dialog cg-save-lib-dialog';
    saveDialog=dlg;
    const form=document.createElement('form');
    form.className='cg-import-body';
    form.innerHTML='';

    const head=document.createElement('div');
    head.className='cg-import-head';
    const h=document.createElement('strong');
    h.textContent='将原理图（含坐标）永久存入本机电路库';
    const closeBtn=document.createElement('button');
    closeBtn.type='button';closeBtn.className='cg-import-close';closeBtn.textContent='×';
    closeBtn.onclick=()=>dlg.close();
    head.append(h,closeBtn);

    const lead=document.createElement('p');
    lead.className='cg-import-note';
    lead.textContent=imp.rnlApplied
      ? '当前源码包含从 Virtuoso 原图提取的完整 OpenAccess 坐标、符号与连线（RNL 0.4），保存后将作为正式单元写入本地 lib/ 并纳入 Git 版本控制。'
      : imp.autoLayoutApplied
        ? '当前源码包含 RNL Solver 自动生成的坐标与正交连线，保存后将作为正式单元写入本地 lib/ 并纳入 Git 版本控制。'
        : '将当前导入的网表源码写入本地 lib/ 电路库并纳入 Git 版本控制。';

    const libLabel=document.createElement('label');
    libLabel.className='cg-import-field';
    let libField;
    if(libs.length){
      libLabel.append(Object.assign(document.createElement('span'),{textContent:'目标本机电路库'}));
      libField=document.createElement('select');
      for(const l of libs){
        const opt=document.createElement('option');
        opt.value=l.id;
        opt.textContent=`${l.name||l.id} (${l.id})`;
        libField.append(opt);
      }
    }else{
      libLabel.append(Object.assign(document.createElement('span'),{textContent:'新建本机电路库 ID（将自动创建）'}));
      libField=document.createElement('input');
      libField.type='text';
      libField.value=sanitizeCellId(imp.libName||'my_circuits').toLowerCase();
      libField.required=true;
    }
    libLabel.append(libField);

    const cellLabel=document.createElement('label');
    cellLabel.className='cg-import-field';
    cellLabel.append(Object.assign(document.createElement('span'),{textContent:'单元 ID（英文字母、数字、下划线或短横线）'}));
    const cellInput=document.createElement('input');
    cellInput.type='text';
    cellInput.value=avoidSharedSubcircuitCellId(
      sanitizeCellId(imp.cellName||imp.name||imp.fileName),
      dependencies,
    );
    cellInput.required=true;
    cellLabel.append(cellInput);

    const descLabel=document.createElement('label');
    descLabel.className='cg-import-field';
    descLabel.append(Object.assign(document.createElement('span'),{textContent:'说明（可选）'}));
    const descInput=document.createElement('input');
    descInput.type='text';
    descInput.value=imp.fromSchematic&&imp.rnlApplied
      ? `Imported from Virtuoso schematic (${imp.libName||''}/${imp.cellName||imp.fileName}) with exact OA RNL coordinates.`
      : imp.autoLayoutApplied
        ? `Imported netlist (${imp.fileName}) with RNL Solver auto-layout coordinates.`
        : `Imported netlist (${imp.fileName}).`;
    descLabel.append(descInput);

    const kindLabel=document.createElement('label');
    kindLabel.className='cg-import-field';
    kindLabel.append(Object.assign(document.createElement('span'),{textContent:'单元类型'}));
    const kindSelect=document.createElement('select');
    kindSelect.append(
      new Option('电路单元 (circuit · 可被其他原理图复用)','circuit'),
      new Option('仿真测试台 (testbench · 顶层激励与分析)','testbench'),
    );
    kindSelect.value=inferImportedCellKind(imp,rawText);
    kindLabel.append(kindSelect);

    const externalDeps=detectExternalModelDeps(imp,rawText);
    const simViewContent=buildSanitizedSimulationView(imp,externalDeps);
    const hasVerilogaView=typeof imp.verilogaText==='string'&&imp.verilogaText.trim().length>0;
    const companionNotes=[];
    if(externalDeps.length)companionNotes.push(`检测到 ${externalDeps.length} 项外部 PDK/模型依赖（自动标记 requires_external_models）`);
    if(simViewContent)companionNotes.push('将同步写入脱敏后的 simulation 仿真配置视图');
    if(hasVerilogaView)companionNotes.push('将同步写入同名 veriloga (.va) 视图');
    const companionHint=companionNotes.length
      ? Object.assign(document.createElement('p'),{className:'cg-import-note',textContent:companionNotes.join('；')+'。'})
      : null;

    let redactCheck=null;
    const redactWrap=document.createElement('label');
    redactWrap.className='cg-import-check';
    if(containsPrivate){
      redactCheck=document.createElement('input');
      redactCheck.type='checkbox';
      redactCheck.checked=true;
      redactWrap.append(redactCheck,document.createTextNode('检测到远端服务器绝对路径（/home/...），存入 Git 电路库时自动脱敏该路径'));
    }

    const errBox=document.createElement('p');
    errBox.className='cg-import-error';
    errBox.hidden=true;

    const foot=document.createElement('div');
    foot.className='cg-import-actions-row';
    const cancelBtn=document.createElement('button');
    cancelBtn.type='button';cancelBtn.textContent='取消';
    cancelBtn.onclick=()=>dlg.close();
    const submitBtn=document.createElement('button');
    submitBtn.type='submit';submitBtn.className='is-primary';submitBtn.textContent='确认存入电路库';
    foot.append(cancelBtn,submitBtn);

    form.append(lead,libLabel,cellLabel,kindLabel,descLabel);
    if(companionHint)form.append(companionHint);
    if(containsPrivate)form.append(redactWrap);
    form.append(errBox,foot);

    form.onsubmit=async event=>{
      event.preventDefault();
      errBox.hidden=true;
      const libraryId=libField.value.trim();
      const cellId=cellInput.value.trim();
      if(!libraryId||!cellId){
        errBox.textContent='请选择或填写目标电路库及有效的单元 ID。';
        errBox.hidden=false;
        return;
      }
      submitBtn.disabled=true;
      submitBtn.textContent='正在写入电路库…';
      try{
        const freshCat=await libraryBridge.request('catalog',{});
        let baseCommit=freshCat?.base_commit;
        if(!baseCommit)throw Error('未能获取当前 Git 基线提交，请先确认本机工作区状态。');
        const existsLive=Array.isArray(freshCat?.libraries)&&freshCat.libraries.some(l=>l?.id===libraryId);
        if(!existsLive){
          const libKey='imp-lib-'+(globalThis.crypto?.randomUUID?.()||(Date.now().toString(36)+'-'+Math.random().toString(36).slice(2,10)));
          const libRes=await libraryBridge.request('execute',{
            operation:'create_library',
            args:{library_id:libraryId,name:libraryId,description:'Created from imported schematic.',base_commit:baseCommit},
            idempotency_key:libKey,
          });
          baseCommit=libRes?.base_commit||libRes?.commit||baseCommit;
        }
        const finalContent=(redactCheck?.checked?sanitizeForPublicLibrary(rawText):rawText);
        const key='imp-save-'+(globalThis.crypto?.randomUUID?.()||(Date.now().toString(36)+'-'+Math.random().toString(36).slice(2,10)));
        const args={
          library_id:libraryId,
          cell_id:cellId,
          name:imp.cellName||cellId,
          description:descInput.value.trim(),
          kind:kindSelect.value==='testbench'?'testbench':'circuit',
          requires_external_models:externalDeps.length>0,
          content:finalContent,
          support_files:Object.fromEntries(Object.entries(dependencies).map(([path,body])=>
            [path,redactCheck?.checked?sanitizeForPublicLibrary(body):body])),
          base_commit:baseCommit,
        };
        const result=await libraryBridge.request('execute',{operation:'create_cell',args,idempotency_key:key});
        baseCommit=result?.base_commit||result?.commit||baseCommit;
        const extraSaved=[];
        const extraWarnings=[];
        const simTargetCell=result?.testbench_cell_id||cellId;
        if(simViewContent){
          try{
            const simKey='imp-sim-'+(globalThis.crypto?.randomUUID?.()||(Date.now().toString(36)+'-'+Math.random().toString(36).slice(2,10)));
            const simRes=await libraryBridge.request('execute',{
              operation:'create_view',
              args:{library_id:libraryId,cell_id:simTargetCell,view_id:'simulation',label:'Maestro / Simulation',content:simViewContent,base_commit:baseCommit},
              idempotency_key:simKey,
            });
            baseCommit=simRes?.base_commit||simRes?.commit||baseCommit;
            extraSaved.push('simulation');
          }catch(viewErr){
            extraWarnings.push(`simulation 视图跳过：${viewErr?.message||String(viewErr)}`);
          }
        }
        if(hasVerilogaView){
          try{
            const vaBody=redactCheck?.checked?sanitizeForPublicLibrary(imp.verilogaText):imp.verilogaText;
            const vaKey='imp-va-'+(globalThis.crypto?.randomUUID?.()||(Date.now().toString(36)+'-'+Math.random().toString(36).slice(2,10)));
            const vaRes=await libraryBridge.request('execute',{
              operation:'create_view',
              args:{library_id:libraryId,cell_id:cellId,view_id:'veriloga',label:'Verilog-A',content:vaBody,base_commit:baseCommit},
              idempotency_key:vaKey,
            });
            baseCommit=vaRes?.base_commit||vaRes?.commit||baseCommit;
            extraSaved.push('veriloga');
          }catch(viewErr){
            extraWarnings.push(`veriloga 视图跳过：${viewErr?.message||String(viewErr)}`);
          }
        }
        dlg.close();
        const extraSuffix=extraSaved.length?`（含 ${extraSaved.join(' / ')} 视图）`:'';
        notify(`已将「${cellId}」存入电路库 ${libraryId}${extraSuffix}。`);
        if(extraWarnings.length)notify(extraWarnings.join('；'),{kind:'warning'});
        await onSavedToLibrary?.({libraryId,cellId,result});
      }catch(error){
        errBox.textContent=error?.message||String(error);
        errBox.hidden=false;
      }finally{
        submitBtn.disabled=false;
        submitBtn.textContent='确认存入电路库';
      }
    };

    dlg.append(head,form);
    dlg.addEventListener('close',()=>{try{dlg.remove();}catch{}if(saveDialog===dlg)saveDialog=null;});
    document.body.append(dlg);
    dlg.showModal();
  }

  function update(){
    if(destroyed||!ensureDom())return;
    const imp=getImported();
    if(!imp){
      wrap.hidden=true;
      return;
    }
    wrap.hidden=false;
    if(imp.fromSchematic&&imp.rnlApplied){
      badge.textContent='Virtuoso 原图坐标（免 Agent）';
      badge.dataset.kind='virtuoso';
    }else if(imp.autoLayoutApplied){
      const st=imp.autoLayoutStats;
      badge.textContent=st&&st.unplacedInstances===0
        ? `RNL Solver 已绘图 (${st.placedInstances} 器件)`
        : 'RNL Solver 部分绘图';
      badge.dataset.kind=st&&st.unplacedInstances>0?'warn':'solved';
    }else if(imp.autoLayoutError){
      badge.textContent='待绘图（可请 Agent 协助）';
      badge.dataset.kind='warn';
    }else if(imp.clean||imp.autoLayoutStats?.instances===0){
      badge.textContent='空白画布';
      badge.dataset.kind='solved';
    }else{
      badge.textContent='已导入 RNL 坐标';
      badge.dataset.kind='solved';
    }
    if(imp.autoLayoutMode&&layoutSelect)layoutSelect.value=imp.autoLayoutMode;
    relayoutBtn.disabled=busy;
    relayoutBtn.textContent=busy?'求解中…':'⚡ 自动布局';
    layoutSelect.disabled=busy;
    agentBtn.disabled=busy||typeof onAskAgent!=='function';
    downloadBtn.disabled=busy;
    saveLibBtn.disabled=busy;
    saveLibBtn.hidden=!libraryBridge;
  }

  return {
    update,
    destroy(){
      destroyed=true;
      if(saveDialog){try{saveDialog.close();saveDialog.remove();}catch{}saveDialog=null;}
      if(wrap){try{wrap.remove();}catch{}wrap=null;}
    },
  };
}
