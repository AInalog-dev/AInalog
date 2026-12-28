export const CIRCUIT_EXTENSIONS=Object.freeze([
  '.scs','.sp','.spi','.spice','.cir','.ckt','.net',
  '.inc','.va','.vams','.v','.rnl','.txt','.cdl','.mdl',
]);

const CIRCUIT_EXT_SET=new Set(CIRCUIT_EXTENSIONS);
const MAX_LOCAL_FILES=64;
const MAX_SINGLE_FILE_BYTES=1024*1024;
const MAX_BUNDLE_BYTES=1400*1024;
const SENSITIVE_NAME=/^(?:\.|id_rsa|id_dsa|id_ecdsa|id_ed25519|authorized_keys$|known_hosts$|shadow$|passwd$)|(?:\.(?:key|pem|p12|pfx|jks|lic|ppk)$)|(?:secret|password|passwd|token|credential|license)/i;

export function isCircuitFileName(name){
  if(typeof name!=='string'||!name)return false;
  const base=name.split(/[\\/]/).pop()||'';
  if(!base||SENSITIVE_NAME.test(base))return false;
  const dot=base.lastIndexOf('.');
  if(dot<0)return false;
  return CIRCUIT_EXT_SET.has(base.slice(dot).toLowerCase());
}

export function normalizeRelativePath(raw){
  if(typeof raw!=='string')return null;
  const cleaned=raw.replace(/\\/g,'/').replace(/^\/+/,'').replace(/^\.\//,'');
  if(!cleaned||cleaned.length>512||/[\x00-\x1f\x7f]/.test(cleaned))return null;
  const parts=cleaned.split('/').filter(Boolean);
  if(!parts.length||parts.some(p=>p==='.'||p==='..'||SENSITIVE_NAME.test(p)))return null;
  return parts.join('/');
}

export function scoreEntryCandidate(relPath){
  const parts=String(relPath||'').split('/');
  const base=(parts.at(-1)||'').toLowerCase();
  const depth=parts.length-1;
  let score=Math.max(0,40-depth*12);
  if(base.endsWith('.scs'))score+=28;
  else if(base.endsWith('.sp')||base.endsWith('.spice')||base.endsWith('.cir'))score+=22;
  else if(base.endsWith('.rnl'))score+=18;
  else if(base.endsWith('.net')||base.endsWith('.ckt')||base.endsWith('.cdl'))score+=14;
  else if(base.endsWith('.va')||base.endsWith('.vams'))score+=6;
  if(/^tb[_-]|[_-]tb\./i.test(base))score+=18;
  if(/top|main|schematic/i.test(base))score+=12;
  if(/model|corner|param|lib|inc|header/i.test(base))score-=14;
  return score;
}

export function formatByteSize(bytes){
  if(!Number.isFinite(bytes)||bytes<0)return '';
  if(bytes<1024)return bytes+' B';
  if(bytes<1024*1024)return (bytes/1024).toFixed(1)+' KB';
  return (bytes/(1024*1024)).toFixed(2)+' MB';
}

/** Normalize picked local files or a directory upload into a clean entry + support bundle. */
export function prepareLocalImportFiles(entries){
  const list=Array.isArray(entries)?entries:[];
  const valid=[];
  const skipped=[];
  for(const item of list){
    const rel=normalizeRelativePath(item?.path||item?.name||'');
    if(!rel){skipped.push({path:String(item?.path||item?.name||''),reason:'invalid_or_sensitive_path'});continue;}
    if(!isCircuitFileName(rel)){skipped.push({path:rel,reason:'unsupported_extension'});continue;}
    if(typeof item?.text!=='string'){skipped.push({path:rel,reason:'not_text'});continue;}
    const size=new TextEncoder().encode(item.text).byteLength;
    if(size===0){skipped.push({path:rel,reason:'empty_file'});continue;}
    if(size>MAX_SINGLE_FILE_BYTES){skipped.push({path:rel,reason:'exceeds_1mib'});continue;}
    valid.push({path:rel,text:item.text,size});
  }
  if(!valid.length)throw Error('未找到可导入的网表文件（支持 .scs / .sp / .spice / .cir / .va / .rnl / .txt，单文件 ≤ 1 MiB）。');

  // If all files share a single top-level directory (from webkitdirectory), strip that prefix as projectName.
  const firstSegs=new Set(valid.map(f=>f.path.includes('/')?f.path.split('/')[0]:''));
  let projectName='';
  let stripped=valid;
  if(firstSegs.size===1){
    const only=[...firstSegs][0];
    if(only){
      projectName=only;
      stripped=valid.map(f=>({...f,path:f.path.slice(only.length+1)}));
    }
  }
  const limited=stripped.slice(0,MAX_LOCAL_FILES);
  if(stripped.length>MAX_LOCAL_FILES){
    for(const extra of stripped.slice(MAX_LOCAL_FILES))skipped.push({path:extra.path,reason:'file_count_limit'});
  }
  const candidates=[...limited].sort((a,b)=>scoreEntryCandidate(b.path)-scoreEntryCandidate(a.path)||a.path.localeCompare(b.path));
  const filesByPath=Object.create(null);
  for(const row of limited)filesByPath[row.path]=row.text;
  const defaultEntry=candidates[0].path;
  if(!projectName)projectName=defaultEntry.split('/').pop().replace(/\.[^.]+$/,'')||defaultEntry;
  return {projectName,candidates:candidates.map(c=>({path:c.path,size:c.size})),defaultEntry,filesByPath,skipped};
}

/** Split a local bundle into entry text + bounded relative support_files for onboarding/RNL. */
export function selectImportEntry({filesByPath,entryPath,projectName=''}){
  const cleanEntry=normalizeRelativePath(entryPath);
  if(!cleanEntry||!Object.hasOwn(filesByPath||{},cleanEntry))throw Error('请选择有效的顶层入口网表文件。');
  const text=filesByPath[cleanEntry];
  const fileName=cleanEntry.split('/').pop()||cleanEntry;
  const entryDir=cleanEntry.includes('/')?cleanEntry.slice(0,cleanEntry.lastIndexOf('/')):'';
  const supportFiles={};
  const rnlSnapshot=Object.create(null);
  rnlSnapshot['/'+cleanEntry]=text;
  let totalBytes=new TextEncoder().encode(text).byteLength;
  for(const [rel,content] of Object.entries(filesByPath)){
    if(rel===cleanEntry)continue;
    rnlSnapshot['/'+rel]=content;
    // Onboarding support_files are written relative to the entry's support root.
    let supportKey=rel;
    if(entryDir&&rel.startsWith(entryDir+'/'))supportKey=rel.slice(entryDir.length+1);
    const bytes=new TextEncoder().encode(content).byteLength;
    if(totalBytes+bytes>MAX_BUNDLE_BYTES)throw Error('导入文件集合超过大小限制。');
    if(Object.hasOwn(supportFiles,supportKey))throw Error('重复的相对依赖路径 '+supportKey);
    supportFiles[supportKey]=content;
    totalBytes+=bytes;
  }
  return {
    projectName:projectName||fileName.replace(/\.[^.]+$/,'')||fileName,
    entryPath:cleanEntry,
    fileName,
    text,
    supportFiles,
    rnlSnapshot,
  };
}


const WIN_DRIVE_PATH_RE=/^[A-Za-z]:[\\/]/;
const WIN_UNC_PATH_RE=/^\\\\[^\\/\s]+[\\/][^\\/\s]+/;

function isExternalAbsolutePath(raw){
  if(typeof raw!=='string'||!raw)return false;
  return raw.startsWith('/')||WIN_DRIVE_PATH_RE.test(raw)||WIN_UNC_PATH_RE.test(raw);
}

function normalizePosixAbsolutePath(raw){
  if(typeof raw!=='string')return null;
  if(WIN_DRIVE_PATH_RE.test(raw)){
    const drive=raw[0].toUpperCase()+':';
    const rest=raw.slice(2).replace(/\\/g,'/');
    const parts=[];
    for(const seg of rest.split('/')){
      if(!seg||seg==='.')continue;
      if(seg==='..'){if(parts.length)parts.pop();}
      else parts.push(seg);
    }
    return drive+'/'+parts.join('/');
  }
  if(WIN_UNC_PATH_RE.test(raw)){
    const rest=raw.replace(/^\\\\+/,'').replace(/\\/g,'/');
    const parts=[];
    for(const seg of rest.split('/')){
      if(!seg||seg==='.')continue;
      if(seg==='..'){if(parts.length>2)parts.pop();}
      else parts.push(seg);
    }
    return '//'+parts.join('/');
  }
  if(!raw.startsWith('/'))return null;
  const parts=[];
  for(const seg of raw.split('/')){
    if(!seg||seg==='.')continue;
    if(seg==='..'){if(parts.length)parts.pop();}
    else parts.push(seg);
  }
  return '/'+parts.join('/');
}

function buildExternalPdkStubs(text){
  const byPath=new Map();
  const re=/^\s*(?:\.?include|\.lib)\s+(?:"([^"]+)"|'([^']+)'|([^\s;]+))(.*)$/gim;
  for(const m of String(text||'').matchAll(re)){
    const raw=(m[1]||m[2]||m[3]||'').trim();
    if(!isExternalAbsolutePath(raw))continue;
    const rest=m[4]||'';
    const secM=/\bsection\s*=\s*([^\s;]+)/i.exec(rest);
    const sec=secM?secM[1].replace(/^["']|["']$/g,''):'';
    const keys=new Set([raw]);
    const slashRaw=raw.replace(/\\/g,'/');
    if(slashRaw)keys.add(slashRaw);
    const norm=normalizePosixAbsolutePath(raw);
    if(norm){
      keys.add(norm);
      if(!norm.startsWith('/'))keys.add('/'+norm);
    }
    for(const k of keys){
      if(!byPath.has(k))byPath.set(k,new Set());
      if(sec)byPath.get(k).add(sec);
    }
  }
  const stubs=Object.create(null);
  for(const [p,secs] of byPath.entries()){
    const lines=['// External remote PDK include placeholder for browser RNL viewer (resolved on remote EDA server during simulation)'];
    for(const s of secs)lines.push(`section ${s}\nendsection ${s}`);
    stubs[p]=lines.join('\n')+'\n';
  }
  return stubs;
}

/** Build an RNL virtual source object compatible with openSource() and snapshotOnboardingSource(). */
import {projectSource} from './reference-source.js';
import {splitMultiCellNetlist} from './netlist-split.js';

/**
 * Normalize an imported circuit payload before anything reads it.
 * A SpiceOwl/Virtuoso export can hold many subcircuits in one file; split them
 * into one file per cell so managed-schematic source and the RNL core accept it.
 */
export function prepareImportedNetlist(payload={}){
  const source=payload&&typeof payload==='object'?payload:{};
  const fileName=source.fileName||String(source.entryPath||'').split(/[\\/]/).pop()||'imported.scs';
  const cleanEntry=normalizeRelativePath(source.entryPath||fileName)||normalizeRelativePath(fileName)||'imported.scs';
  const baseDir=cleanEntry.includes('/')?cleanEntry.slice(0,cleanEntry.lastIndexOf('/')+1):'';
  const supportFiles={...(source.supportFiles&&typeof source.supportFiles==='object'?source.supportFiles:{})};
  const snapshot=Object.create(null);
  if(source.rnlSnapshot&&typeof source.rnlSnapshot==='object'){
    for(const [k,v] of Object.entries(source.rnlSnapshot)){
      const norm=String(k).startsWith('/')?String(k):'/'+String(k).replace(/\\/g,'/');
      snapshot[norm]=v;
    }
  }
  const reserved=[...Object.keys(snapshot)];
  for(const rel of Object.keys(supportFiles)){
    const cleanRel=normalizeRelativePath(rel);
    if(!cleanRel)continue;
    reserved.push('/'+baseDir+cleanRel,'/'+cleanRel);
  }
  const split=splitMultiCellNetlist({
    text:typeof source.text==='string'?source.text:'',
    fileName,
    cellName:source.cellName||'',
    entryPath:cleanEntry,
    reservedPaths:reserved,
  });
  let changed=split.split;
  const nextText=split.split?split.entryText:(typeof source.text==='string'?source.text:'');
  const nextSupportFiles={...supportFiles};
  if(split.split){
    snapshot['/'+cleanEntry]=split.entryText;
    for(const file of split.files){
      snapshot['/'+file.relativePath]=file.text;
      nextSupportFiles[file.fileName]=file.text;
      reserved.push('/'+file.relativePath,'/'+file.fileName);
    }
  }
  for(const [rel,body] of Object.entries(supportFiles)){
    if(typeof body!=='string')continue;
    const cleanRel=normalizeRelativePath(rel);
    if(!cleanRel||!/\.(?:scs|sp|spi|spice|cir|net|ckt|inc|rnl)$/i.test(cleanRel))continue;
    const supEntry=baseDir+cleanRel;
    const supSplit=splitMultiCellNetlist({
      text:body,
      fileName:cleanRel.split('/').pop()||cleanRel,
      entryPath:supEntry,
      reservedPaths:reserved,
    });
    if(!supSplit.split)continue;
    changed=true;
    nextSupportFiles[rel]=supSplit.entryText;
    snapshot['/'+supEntry]=supSplit.entryText;
    for(const file of supSplit.files){
      snapshot['/'+file.relativePath]=file.text;
      const relChild=baseDir&&file.relativePath.startsWith(baseDir)
        ?file.relativePath.slice(baseDir.length)
        :file.relativePath;
      nextSupportFiles[relChild]=file.text;
      reserved.push('/'+file.relativePath,'/'+relChild);
    }
  }
  if(!changed)return {...source,entryPath:cleanEntry,fileName};
  if(!Object.hasOwn(snapshot,'/'+cleanEntry))snapshot['/'+cleanEntry]=nextText;
  return {...source,entryPath:cleanEntry,fileName,text:nextText,supportFiles:nextSupportFiles,rnlSnapshot:snapshot};
}

export function buildImportedRnlSource(payload={}){
  const prepared=prepareImportedNetlist(payload);
  const {entryPath,fileName,text='',supportFiles={},rnlSnapshot=null}=prepared;
  const cleanEntry=normalizeRelativePath(entryPath||fileName||'imported.scs')||'imported.scs';
  const path='/'+cleanEntry;
  const snapshot=Object.create(null);
  if(rnlSnapshot&&typeof rnlSnapshot==='object'){
    for(const [k,v] of Object.entries(rnlSnapshot)){
      const norm=k.startsWith('/')?k:'/'+k;
      snapshot[norm]=v;
    }
  }
  snapshot[path]=text;
  const baseDir=cleanEntry.includes('/')?cleanEntry.slice(0,cleanEntry.lastIndexOf('/')+1):'';
  for(const [rel,content] of Object.entries(supportFiles||{})){
    const cleanRel=normalizeRelativePath(rel);
    if(!cleanRel)continue;
    const full='/'+baseDir+cleanRel;
    if(full===path)throw Error('依赖文件与入口同名 '+cleanRel);
    if(!Object.hasOwn(snapshot,full)&&!Object.hasOwn(snapshot,'/'+cleanRel))snapshot[full]=content;
  }
  const externalStubs=buildExternalPdkStubs(Object.values(snapshot).filter(v=>typeof v==='string').join('\n'));
  return projectSource({
    name:cleanEntry,
    path,
    readonly:false,
    snapshot,
    files:new Map(Object.entries(snapshot).map(([p,t])=>[p,()=>new Blob([t],{type:'text/plain'})])),
    open:async()=>({path,text:snapshot[path]}),
    read:async requested=>{
      const reqStr=String(requested||'');
      if(Object.hasOwn(externalStubs,reqStr))return externalStubs[reqStr];
      const reqNorm=normalizePosixAbsolutePath(reqStr);
      if(reqNorm&&Object.hasOwn(externalStubs,reqNorm))return externalStubs[reqNorm];
      const norm=reqStr.startsWith('/')?reqStr:'/'+reqStr.replace(/\\/g,'/');
      if(Object.hasOwn(snapshot,norm))return snapshot[norm];
      const stripped=norm.replace(/^\/+/,'');
      if(Object.hasOwn(snapshot,'/'+stripped))return snapshot['/'+stripped];
      if(Object.hasOwn(externalStubs,stripped))return externalStubs[stripped];
      const normAbs=normalizePosixAbsolutePath(norm);
      if(normAbs&&Object.hasOwn(externalStubs,normAbs))return externalStubs[normAbs];
      const normStripped=normalizePosixAbsolutePath(stripped);
      if(normStripped&&Object.hasOwn(externalStubs,normStripped))return externalStubs[normStripped];
      throw Error('依赖文件未包含在当前导入目录中：'+requested);
    },
  });
}

export function formatSshImportError(error){
  const raw=String(error?.message||error||'SSH 导入失败');
  if(
    /Unknown (?:node write route|preflight route|finite onboarding operation|bounded onboarding operation)/i.test(raw)||
    error?.status===404||
    error?.data?.code==='node_unreachable'||
    error?.data?.code==='transport_unknown'||
    /无法读取节点|发送结果尚不确定/.test(raw)
  ){
    return '当前本机后台运行的连接器版本较旧（尚不支持 ssh-browse 远端浏览接口），或请求被本地预检拦截。请更新并重启本机连接器后重新连接，或先使用左侧「本地网表 / 文件夹」导入。';
  }
  if(/Permission denied|publickey|BatchMode|Authentication failed/i.test(raw)){
    return 'SSH 免密登录未通过：'+raw+'。请确认本机已配置 SSH 密钥且能在终端执行 ssh <主机> 免密登录。';
  }
  if(/timed out|Could not resolve hostname|Connection refused/i.test(raw)){
    return '无法连接到 SSH 服务器：'+raw+'。请检查网络/VPN 与主机别名是否正确。';
  }
  return raw;
}

async function readBrowserFileList(fileList){
  const files=Array.from(fileList||[]);
  const out=[];
  for(const file of files){
    const rel=file.webkitRelativePath||file.name;
    if(!isCircuitFileName(rel))continue;
    if(file.size>MAX_SINGLE_FILE_BYTES)continue;
    const text=await file.text();
    out.push({path:rel,text});
  }
  return out;
}


/** Interactive dialog for importing local netlists/folders, with one-click handoff to the unified Remote Library Manager. */
export function createProjectImporter({
  doc=document,
  onImport=null,
  onOpenRemoteLibrary=null,
  getSavedSnapshot=null,
  notify=()=>{},
}={}){
  const el=(tag,cls,text)=>{const n=doc.createElement(tag);if(cls)n.className=cls;if(text!==undefined)n.textContent=text;return n;};
  let destroyed=false,dialog=null;
  let localBundle=null,localSelectedEntry='',localPasteName='my_circuit.scs',localPasteText='',localError='',localBusy=false;

  async function handlePickedLocalFiles(fileList){
    if(localBusy)return;
    localBusy=true;localError='';
    render();
    try{
      const entries=await readBrowserFileList(fileList);
      const bundle=prepareLocalImportFiles(entries);
      localBundle=bundle;
      localSelectedEntry=bundle.defaultEntry;
      if(bundle.candidates.length===1){
        await commitLocalBundle();
        return;
      }
    }catch(error){
      localError=String(error?.message||error);
    }finally{
      localBusy=false;
      if(!destroyed&&dialog?.open)render();
    }
  }

  async function commitLocalBundle(){
    if(!localBundle)return;
    localBusy=true;localError='';
    render();
    try{
      const chosen=selectImportEntry({
        filesByPath:localBundle.filesByPath,
        entryPath:localSelectedEntry||localBundle.defaultEntry,
        projectName:localBundle.projectName,
      });
      if(dialog?.open)dialog.close();
      await onImport?.({
        origin:'local',
        projectName:chosen.projectName,
        entryPath:chosen.entryPath,
        fileName:chosen.fileName,
        text:chosen.text,
        supportFiles:chosen.supportFiles,
        rnlSnapshot:chosen.rnlSnapshot,
        skipped:localBundle.skipped||[],
      });
      localBundle=null;localSelectedEntry='';
    }catch(error){
      localError=String(error?.message||error);
      notify(localError,{kind:'error'});
    }finally{
      localBusy=false;
      if(!destroyed&&dialog?.open)render();
    }
  }

  async function commitPastedNetlist(){
    const name=(localPasteName||'my_circuit.scs').trim();
    const text=localPasteText;
    if(!text.trim()){localError='请先粘贴网表内容。';render();return;}
    localBusy=true;localError='';render();
    try{
      const bundle=prepareLocalImportFiles([{path:name,text}]);
      const chosen=selectImportEntry({filesByPath:bundle.filesByPath,entryPath:bundle.defaultEntry,projectName:bundle.projectName});
      if(dialog?.open)dialog.close();
      await onImport?.({
        origin:'local',
        projectName:chosen.projectName,
        entryPath:chosen.entryPath,
        fileName:chosen.fileName,
        text:chosen.text,
        supportFiles:{},
        rnlSnapshot:chosen.rnlSnapshot,
      });
    }catch(error){
      localError=String(error?.message||error);
      notify(localError,{kind:'error'});
    }finally{
      localBusy=false;
      if(!destroyed&&dialog?.open)render();
    }
  }

  function render(){
    if(destroyed||!dialog)return;
    const body=dialog.querySelector('.cg-import-body');
    if(!body)return;
    body.replaceChildren();

    const desc=el('p','cg-import-desc','导入本机 Spectre / SPICE / Verilog-A / RNL 网表。若不含坐标将自动调用内置 RNL 求解器布局布线；导入文件夹会自动保留相对 include 依赖。');
    body.append(desc);

    if(typeof onOpenRemoteLibrary==='function'){
      const remoteBar=el('div','cg-import-cds-bar');
      const headRow=el('div','cg-import-virtuoso-head');
      const info=el('div');
      info.append(
        el('strong','','远端 EDA 服务器 / Virtuoso 库导入已统一收口至 Library Manager'),
        el('small','cg-import-hint','通过本机 SpiceOwl Connector 浏览 SSH 目录、cds.lib 与 Virtuoso schematic 并一键导出。'),
      );
      const goRemote=el('button','cg-welcome-btn','打开远端服务器库 →');
      goRemote.type='button';
      goRemote.onclick=()=>{dialog?.close();onOpenRemoteLibrary();};
      headRow.append(info,goRemote);
      remoteBar.append(headRow);
      body.append(remoteBar);
    }

    const savedSnap=typeof getSavedSnapshot==='function'?getSavedSnapshot():null;
    if(savedSnap&&savedSnap.text){
      const restoreBar=el('div','cg-import-cds-bar');
      const originTag=savedSnap.rnlApplied
        ? 'Virtuoso 原图坐标'
        : savedSnap.autoLayoutApplied
          ? 'RNL Solver 自动布局'
          : '已缓存源码';
      const headRow=el('div','cg-import-virtuoso-head');
      const info=el('div');
      info.append(
        el('strong','',`上次导入：${savedSnap.fileName}（${originTag}）`),
        el('small','cg-import-hint',savedSnap.remotePath?`来源：${savedSnap.sshTarget||''} ${savedSnap.remotePath}`:'已保存在浏览器本地缓存，刷新后可一键恢复。'),
      );
      const restoreBtn=el('button','cg-welcome-btn','恢复上次导入');
      restoreBtn.type='button';restoreBtn.disabled=localBusy;
      restoreBtn.onclick=async()=>{
        if(dialog?.open)dialog.close();
        await onImport?.({...savedSnap,restoredFromSnapshot:true});
      };
      headRow.append(info,restoreBtn);
      restoreBar.append(headRow);
      body.append(restoreBar);
    }

    const fileInput=el('input');
    fileInput.type='file';fileInput.multiple=true;fileInput.hidden=true;
    fileInput.accept=CIRCUIT_EXTENSIONS.join(',');
    fileInput.addEventListener('change',()=>{if(fileInput.files?.length)void handlePickedLocalFiles(fileInput.files);fileInput.value='';});

    const folderInput=el('input');
    folderInput.type='file';folderInput.multiple=true;folderInput.hidden=true;
    folderInput.setAttribute('webkitdirectory','');
    folderInput.addEventListener('change',()=>{if(folderInput.files?.length)void handlePickedLocalFiles(folderInput.files);folderInput.value='';});

    const dropzone=el('div','cg-import-dropzone');
    dropzone.addEventListener('dragover',e=>{e.preventDefault();dropzone.classList.add('is-dragover');});
    dropzone.addEventListener('dragleave',()=>dropzone.classList.remove('is-dragover'));
    dropzone.addEventListener('drop',e=>{
      e.preventDefault();dropzone.classList.remove('is-dragover');
      if(e.dataTransfer?.files?.length)void handlePickedLocalFiles(e.dataTransfer.files);
    });
    const pickRow=el('div','cg-import-pick-row');
    const pickFileBtn=el('button','cg-welcome-primary',localBusy?'正在读取…':'选择本地网表文件 (.scs / .sp / .cir)');
    pickFileBtn.type='button';pickFileBtn.disabled=localBusy;
    pickFileBtn.onclick=()=>fileInput.click();
    const pickDirBtn=el('button','cg-welcome-btn','选择本地项目文件夹（含 include 依赖）');
    pickDirBtn.type='button';pickDirBtn.disabled=localBusy;
    pickDirBtn.onclick=()=>folderInput.click();
    pickRow.append(pickFileBtn,pickDirBtn);
    dropzone.append(pickRow,el('small','cg-import-hint','也可以直接把 .scs / .sp / .cir 文件拖拽到这里；文件仅在浏览器内存中渲染。'),fileInput,folderInput);
    body.append(dropzone);

    if(localBundle){
      const box=el('div','cg-import-bundle');
      box.append(el('strong','',`已读取「${localBundle.projectName}」· 共 ${localBundle.candidates.length} 个网表文件`));
      const label=el('label','cg-import-field');
      label.append(el('span','','选择顶层入口网表（其余文件将作为 include 依赖一同保留）'));
      const sel=el('select');
      for(const c of localBundle.candidates){
        sel.append(new Option(`${c.path}  (${formatByteSize(c.size)})`,c.path));
      }
      sel.value=localSelectedEntry||localBundle.defaultEntry;
      sel.onchange=()=>{localSelectedEntry=sel.value;};
      label.append(sel);
      const actions=el('div','cg-welcome-actions');
      const go=el('button','cg-welcome-primary',localBusy?'正在打开…':'导入项目并打开顶层原理图');
      go.type='button';go.disabled=localBusy;go.onclick=()=>void commitLocalBundle();
      const clear=el('button','cg-welcome-btn','重新选择');
      clear.type='button';clear.disabled=localBusy;clear.onclick=()=>{localBundle=null;localSelectedEntry='';render();};
      actions.append(go,clear);
      box.append(label,actions);
      body.append(box);
    }

    const pasteDetails=el('details','cg-import-paste');
    pasteDetails.append(el('summary','','或直接粘贴一段网表文本快速开始'));
    const nameField=el('label','cg-import-field');
    nameField.append(el('span','','文件名'));
    const nameInput=el('input');nameInput.type='text';nameInput.value=localPasteName;nameInput.placeholder='my_circuit.scs';
    nameInput.oninput=()=>{localPasteName=nameInput.value;};
    nameField.append(nameInput);
    const textArea=el('textarea');textArea.rows=6;textArea.placeholder='simulator lang=spectre\nsubckt INV in out vdd vss\n...\nends INV';
    textArea.value=localPasteText;
    textArea.oninput=()=>{localPasteText=textArea.value;};
    const pasteBtn=el('button','cg-welcome-btn','导入粘贴的网表');
    pasteBtn.type='button';pasteBtn.disabled=localBusy;pasteBtn.onclick=()=>void commitPastedNetlist();
    pasteDetails.append(nameField,textArea,pasteBtn);
    body.append(pasteDetails);

    if(localError)body.append(el('p','cg-import-error',localError));
  }

  function open(initialTab='local'){
    if(destroyed)return;
    if(initialTab==='ssh'&&typeof onOpenRemoteLibrary==='function'){
      onOpenRemoteLibrary();
      return;
    }
    if(!dialog){
      dialog=el('dialog','cg-import-dialog');
      dialog.setAttribute('aria-label','导入本地网表 / 文件夹');
      dialog.addEventListener('keydown',e=>e.stopPropagation());
      const head=el('header','cg-import-head');
      head.append(el('strong','','导入本地网表 / 文件夹'));
      const close=el('button','cg-welcome-btn','关闭');
      close.type='button';close.onclick=()=>dialog.close();
      head.append(close);
      const body=el('div','cg-import-body');
      dialog.append(head,body);
      doc.body.append(dialog);
    }
    if(!dialog.open)dialog.showModal();
    render();
  }

  return {
    open,
    openLocal:()=>open('local'),
    openSsh:()=>open('ssh'),
    close:()=>dialog?.close(),
    destroy(){
      if(destroyed)return;
      destroyed=true;
      dialog?.close();
      dialog?.remove();
    },
  };
}
