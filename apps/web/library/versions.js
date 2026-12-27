import {shortFileName} from './history-diff.js';
import {
  ciBadgeText,
  node,
  note,
  pill,
  renderCiTab,
  renderFilesTab,
  renderHistoryTab,
  renderSubmitTab,
  row,
} from './versions-render.js';
import {
  createLocalCircuitVcsStore,
  inferDefaultTbCiFromNetlist,
  normalizeVcsKey,
} from '../../../modules/workspace/circuit-vcs.js';

const short=value=>typeof value==='string'?value.slice(0,8):'—';
export const testbenchExecutionLabel=status=>({passed:'已通过全部验收指标',failed:'未满足部分验收指标',partial:'部分指标已验收（含未采集项）',running:'Testbench CI 仿真运行中…',invalid:'分析或验收数据无效',unknown:'CI 状态尚未确认',not_run:'尚未运行 CI',not_configured:'尚未配置验收指标'}[status]||'CI 状态尚未确认');

export function textDiff(before,after){
  if(before===after)return '尚无修改。';
  if(before.length+after.length>524288)return '文件较大；保存后查看完整差异。';
  const a=before.split('\n'),b=after.split('\n');let start=0,end=0;
  while(start<a.length&&start<b.length&&a[start]===b[start])start++;
  while(end<a.length-start&&end<b.length-start&&a[a.length-end-1]===b[b.length-end-1])end++;
  const removed=a.slice(start,a.length-end),added=b.slice(start,b.length-end),limit=120;
  return [`@@ -${start+1},${removed.length} +${start+1},${added.length} @@`,...removed.slice(0,limit).map(line=>'-'+line),...added.slice(0,limit).map(line=>'+'+line),...(removed.length>limit||added.length>limit?['… 差异显示已截断；保存使用完整文本。']:[])].join('\n');
}

const stemName=path=>(shortFileName(String(path||'circuit.scs')).replace(/\.[^.]+$/,'')||'circuit');

function resolveCircuitScope(getActiveCircuit,getSelection,getLiveSourceText){
  const active=typeof getActiveCircuit==='function'?getActiveCircuit():null;
  if(active?.entryPayload){
    const ep=active.entryPayload;
    const fileName=String(ep.file_name||(ep.entry_path?shortFileName(ep.entry_path):'circuit.scs')).trim()||'circuit.scs';
    const libLabel=String(ep.library_name||ep.lib_name||ep.project_name||active.badge||'workspace').trim();
    const cellLabel=String(ep.cell_name||active.label||stemName(fileName)).trim();
    const libKey=normalizeVcsKey(libLabel,'workspace');
    const cellKey=normalizeVcsKey(cellLabel,'top');
    const supportFiles=ep.support_files&&typeof ep.support_files==='object'?ep.support_files:{};
    const liveText=typeof getLiveSourceText==='function'?getLiveSourceText():null;
    return {
      key:`${libKey}::${cellKey}`,lib_key:libKey,cell_key:cellKey,lib_label:libLabel,cell_label:cellLabel,
      display_title:`${active.badge||libLabel} / ${active.label||cellLabel}`,subtitle:active.meta||fileName,
      file_name:fileName,files:[fileName,...Object.keys(supportFiles)],
      primary_text:!Object.keys(supportFiles).length&&typeof liveText==='string'&&liveText.length?liveText:String(ep.netlist_text||''),
      support_files:supportFiles,
    };
  }
  const sel=typeof getSelection==='function'?getSelection():null;
  if(sel){
    const fileName=shortFileName(sel.entry||`${sel.cell_id||'circuit'}.scs`);
    const libLabel=String(sel.library||sel.library_id||'workspace').trim();
    const cellLabel=String(sel.cell||sel.cell_id||stemName(fileName)).trim();
    const libKey=normalizeVcsKey(sel.library_id||libLabel,'workspace');
    const cellKey=normalizeVcsKey(sel.cell_id||cellLabel,'top');
    const liveText=typeof getLiveSourceText==='function'?getLiveSourceText():'';
    return {
      key:`${libKey}::${cellKey}`,lib_key:libKey,cell_key:cellKey,lib_label:libLabel,cell_label:cellLabel,
      display_title:`${libLabel} / ${cellLabel}`,subtitle:sel.view||sel.view_id||fileName,
      file_name:fileName,files:Array.isArray(sel.files)&&sel.files.length?sel.files:[sel.entry||fileName],
      primary_text:typeof liveText==='string'?liveText:'',support_files:{},
    };
  }
  return null;
}

/** Per-library/per-cell Circuit VCS, Milestone Pull Request, Instant Rollback, and Testbench CI panel. */
import {workingVersions} from './working-versions.js';
export function mountLibraryVersions({
  element,getSelection=null,subscribeSelection=null,getActiveCircuit=null,getLiveSourceText=null,
  applyRolledBackText=null,spiceowlAdapter=null,spiceowlConnector=null,liveSync=null,localVcsStore=null,
  notify=()=>{},onBrowse=()=>{},deferLoad=false,onActivate=async()=>{},bridge=null,
}={}){
  let css=null;
  if(typeof document!=='undefined'&&document.head){
    const href=new URL('./versions.css',import.meta.url).href;
    if(![...document.head.querySelectorAll('link[rel="stylesheet"]')].some(el=>el.href===href)){
      css=node('link');css.rel='stylesheet';css.href=href;document.head.append(css);
    }
  }
  const root=node('section',undefined,'cg-cell-versions');
  root.setAttribute('aria-label','电路版本管理');
  element.replaceChildren(root);
  const managed=workingVersions(root,bridge,notify);

  const fallbackStore=localVcsStore||createLocalCircuitVcsStore();
  let scope=null,vcsState=null,backendMode='local';
  let tab='files',busy=false,loading=false,disposed=false,generation=0;
  let error='',message='';
  let selectedFile='',editorText='',editorBaseline='',editorDirty=false;
  let inspectDiff=null,diffMode=null,diffExpanded=false;
  let showPrForm=false,ciDraft=null,ciDraftScopeKey='',showYaml=false;
  let prDraft={version:'',title:'',labels:'',reason_unmet:'',circuit_changes:'',body:'',metrics:{},run_id:null};

  const isSpiceOwlLive=()=>Boolean(spiceowlAdapter?.isConnected?.()&&spiceowlAdapter?.isDirectConnector?.()&&typeof spiceowlAdapter?.vcsState==='function');
  const fail=e=>{error=e?.message||String(e);notify(error,{kind:'error'});render();};
  const btn=(label,action,opts={})=>{
    const b=node('button',label,opts.cls||'');b.type='button';b.disabled=Boolean(opts.disabled);
    if(opts.title)b.title=opts.title;b.onclick=()=>Promise.resolve().then(action).catch(fail);return b;
  };

  function resolveFileText(filePath){
    if(!scope)return '';
    if(!filePath||filePath===scope.file_name){
      if(Object.keys(scope.support_files||{}).length)return scope.primary_text;
      const live=typeof getLiveSourceText==='function'?getLiveSourceText():null;
      return typeof live==='string'&&live.length?live:scope.primary_text;
    }
    return scope.support_files&&typeof scope.support_files[filePath]==='string'?scope.support_files[filePath]:'';
  }

  function syncEditorFromCanvas({force=false}={}){
    if(!scope)return;
    selectedFile=selectedFile&&scope.files.includes(selectedFile)?selectedFile:scope.file_name;
    const text=resolveFileText(selectedFile);
    if(force||!editorDirty){editorText=text;editorBaseline=text;editorDirty=false;}
  }

  function ensureCiDraft({force=false}={}){
    if(!scope)return null;
    if(!force&&ciDraft&&ciDraftScopeKey===scope.key)return ciDraft;
    const ex=vcsState?.ci_suite;
    ciDraft=ex&&typeof ex==='object'?{
      enabled:ex.enabled!==false,name:ex.name||`${scope.cell_label} Testbench CI`,tb_cell:ex.tb_cell||scope.cell_label,
      tb_file:ex.tb_file||scope.file_name,simulator:ex.simulator||'spectre',
      analyses:(ex.analyses||['dcOp','ac','tran']).join(', '),corners:(ex.corners||['TT']).join(', '),
      specs:(ex.specs||[]).map(s=>({
        metric:String(s.metric||''),label:String(s.label||s.metric||''),op:String(s.op||'>='),
        target:s.target==null?'':String(s.target),target_max:s.target_max==null?'':String(s.target_max),unit:String(s.unit||''),
      })),
    }:null;
    ciDraftScopeKey=scope.key;
    return ciDraft;
  }

  function latestMilestone(){
    const steps=Array.isArray(liveSync?.getState?.()?.steps)?liveSync.getState().steps:[];
    for(let i=steps.length-1;i>=0;i--){
      const s=steps[i];
      if(s?.kind==='workflow_milestone'&&s.milestone){
        return {
          version:s.milestone.version||'',title:s.milestone.title||s.title||'',
          reason_unmet:s.milestone.reason_unmet||'',circuit_changes:s.milestone.circuit_changes||'',
          metrics:s.milestone.metrics&&typeof s.milestone.metrics==='object'?{...s.milestone.metrics}:{},
          run_id:s.milestone.run_id||s.sim?.run_id||null,labels:[s.milestone.version,s.milestone.status].filter(Boolean),
        };
      }
    }
    let editStep=null,simStep=null;
    for(let i=steps.length-1;i>=0;i--){
      const s=steps[i];
      if(!simStep&&s?.kind==='sim_run_done'&&s.sim?.metrics)simStep=s;
      if(!editStep&&s?.kind==='schematic_edit'){editStep=s;break;}
    }
    if(editStep||simStep){
      const title=editStep?.title||simStep?.title||'';
      const vm=/\b(v\d+[a-z0-9_-]*)\b/i.exec(title);
      const changes=(editStep?.changes||[]).map(c=>c.param?`${c.param}: ${c.before||''}→${c.after||''}`:`${c.target||''} ${c.after||''}`.trim()).filter(Boolean).join(' · ');
      return {version:vm?vm[1]:'',title,reason_unmet:'',circuit_changes:changes,metrics:simStep?.sim?.metrics?{...simStep.sim.metrics}:{},run_id:simStep?.sim?.run_id||null,labels:[vm?vm[1]:'','ai-milestone'].filter(Boolean)};
    }
    return null;
  }

  async function callVcs(action,payload){
    const args={lib_key:scope.lib_key,cell_key:scope.cell_key,lib_label:scope.lib_label,cell_label:scope.cell_label,...(payload||{})};
    if(loading||!vcsState)throw Error('请先读取版本状态。');
    if(backendMode==='spiceowl'){
      if(!isSpiceOwlLive())throw Error('SpiceOwl 已断开，请重新连接。');
      const map={state:'vcsState',snapshot:'vcsSnapshot',pr:'vcsSubmitPr',pr_status:'vcsUpdatePrStatus',rollback:'vcsRollback',ci_save:'vcsSaveCi',ci_run:'vcsRunCi'};
      return {res:await spiceowlAdapter[map[action]](args),mode:'spiceowl'};
    }
    const localMap={state:'getState',snapshot:'saveSnapshot',pr:'submitPr',pr_status:'updatePrStatus',rollback:'rollback',ci_save:'saveTbCi',ci_run:'runTbCi'};
    return {res:fallbackStore[localMap[action]](args),mode:'local'};
  }

  async function refresh({silent=false,localOnly=false}={}){
    if(disposed)return;
    const ref=getActiveCircuit?.()?.entryPayload?.workspace_ref;
    if(ref){generation++;loading=false;scope=null;return managed(ref,!silent);}
    managed(null);
    const nextScope=resolveCircuitScope(getActiveCircuit,getSelection,getLiveSourceText);
    const scopeChanged=nextScope?.key!==scope?.key;
    scope=nextScope;
    if(!scope){generation++;loading=false;vcsState=null;render();return;}
    if(scopeChanged){vcsState=null;inspectDiff=null;diffMode=null;diffExpanded=false;editorDirty=false;selectedFile=scope.file_name;ciDraft=null;ciDraftScopeKey='';message='';error='';}
    syncEditorFromCanvas({force:scopeChanged});
    const ticket=++generation;
    if(!silent){loading=true;error='';render();}
    try{
      const keyArgs={lib_key:scope.lib_key,cell_key:scope.cell_key,lib_label:scope.lib_label,cell_label:scope.cell_label};
      let nextState=null,nextMode='local';
      if(!localOnly && isSpiceOwlLive()){
        const remote=await spiceowlAdapter.vcsState(keyArgs);
        if(!remote || typeof remote!=='object')throw Error('未收到 SpiceOwl 版本状态。');
        const hasRemote=remote.revisions?.length||remote.pull_requests?.length||remote.ci_suite;
        const seed=hasRemote?null:fallbackStore.getState(keyArgs);
        if(seed?.revisions?.length||seed?.pull_requests?.length||seed?.ci_suite){
          nextState=seed;
        }else{
          nextState=remote;nextMode='spiceowl';
        }
      }else nextState=fallbackStore.getState(keyArgs);
      if(ticket!==generation||disposed)return;
      const changedStore=backendMode!==nextMode;
      vcsState=nextState;backendMode=nextMode;error='';
      ensureCiDraft({force:scopeChanged||changedStore||!ciDraft});
    }catch(e){if(ticket===generation){vcsState=null;backendMode='unavailable';error=e?.message||String(e);}}
    finally{if(ticket===generation&&!disposed){loading=false;render();}}
  }

  async function doSaveSnapshot(){
    if(busy||!scope)return;busy=true;error='';message='';render();
    try{
      const isPrimary=selectedFile===scope.file_name;
      const nextSupport={...scope.support_files};
      const nextNetlist=isPrimary?editorText:resolveFileText(scope.file_name);
      if(!isPrimary)nextSupport[selectedFile]=editorText;
      if(typeof applyRolledBackText==='function'){
        await applyRolledBackText({text:nextNetlist,file_name:scope.file_name,support_files:nextSupport,cell_name:scope.cell_label,lib_name:scope.lib_label,project_name:scope.lib_label},{notifyText:`已将 ${scope.file_name} 改动应用到原理图画布并保存快照。`});
      }
      scope.support_files=nextSupport;
      const {res}=await callVcs('snapshot',{file_name:scope.file_name,netlist_text:nextNetlist,support_files:nextSupport,title:`手动保存 ${shortFileName(selectedFile)}`,actor:'user'});
      vcsState=res.state;editorBaseline=editorText;editorDirty=false;
      message=`已保存快照 ${res.revision?.version||''}（${short(res.revision?.commit_sha)}）。`;notify(message);
    }finally{busy=false;render();}
  }

  async function doRollback(target,labelText=''){
    if(busy||!scope)return;busy=true;error='';message='';render();
    try{
      const {res}=await callVcs('rollback',{target,reason:`用户在版本管理面板手动回档至 ${labelText||target}`,actor:'user'});
      vcsState=res.state;const restored=res.restored;
      if(restored?.text&&typeof applyRolledBackText==='function')await applyRolledBackText(restored,{notifyText:`已回档至 ${restored.version||target} 并刷新原理图画布。`});
      editorText=restored?.text||editorText;editorBaseline=editorText;editorDirty=false;inspectDiff=null;
      message=`已无损回档至 ${restored?.version||target}（新记录 ${res.rollback_revision?.version||''}）。`;notify(message);
    }finally{busy=false;render();}
  }

  async function doSubmitPr(){
    if(busy||!scope)return;
    const title=prDraft.title.trim();
    if(!title)throw Error('请填写 Pull Request 标题（可点击「复用最新 AI 大节点描述」自动填充）。');
    busy=true;error='';message='';render();
    try{
      const labels=prDraft.labels.split(/[,，\s]+/).map(s=>s.trim()).filter(Boolean);
      const {res}=await callVcs('pr',{version:prDraft.version.trim(),title,labels,reason_unmet:prDraft.reason_unmet.trim(),circuit_changes:prDraft.circuit_changes.trim(),body:prDraft.body.trim(),metrics:prDraft.metrics||{},run_id:prDraft.run_id||null,file_name:scope.file_name,netlist_text:resolveFileText(scope.file_name),support_files:scope.support_files,actor:'user'});
      vcsState=res.state;showPrForm=false;prDraft={version:'',title:'',labels:'',reason_unmet:'',circuit_changes:'',body:'',metrics:{},run_id:null};
      const pr=res.pull_request;
      message=`已提交 PR #${pr.pr_number} [${pr.version}]：${pr.title}${pr.ci_status?` · ${ciBadgeText(pr.ci_status,pr.ci_summary)}`:''}`;notify(message);
    }finally{busy=false;render();}
  }

  async function doUpdatePrStatus(prNumber,status){
    if(busy||!scope)return;busy=true;error='';message='';render();
    try{const {res}=await callVcs('pr_status',{pr_number:prNumber,status});vcsState=res.state;message=`PR #${prNumber} 状态已更新为 ${status.toUpperCase()}。`;notify(message);}
    finally{busy=false;render();}
  }

  function generateCiDraftFromCurrent(){
    if(!scope)return;
    const inf=inferDefaultTbCiFromNetlist(resolveFileText(scope.file_name),{cellKey:scope.cell_key,cellLabel:scope.cell_label,fileName:scope.file_name});
    ciDraft={enabled:true,name:inf.name,tb_cell:inf.tb_cell,tb_file:inf.tb_file,simulator:inf.simulator,analyses:inf.analyses.join(', '),corners:inf.corners.join(', '),specs:inf.specs.map(s=>({metric:s.metric,label:s.label||s.metric,op:s.op||'>=',target:String(s.target??''),target_max:s.target_max!==undefined?String(s.target_max):'',unit:s.unit||''}))};
    ciDraftScopeKey=scope.key;message='已根据当前电路网表与分析语句生成 Testbench CI 草案；点击「保存 Testbench CI」立即生效。';render();
  }

  async function doSaveCi(){
    if(busy||!scope||!ciDraft)return;busy=true;error='';message='';render();
    try{
      const specs=(ciDraft.specs||[]).filter(s=>String(s.metric||'').trim()).map(s=>{
        const tNum=Number(s.target);
        const item={metric:String(s.metric).trim(),label:String(s.label||s.metric).trim(),op:String(s.op||'>=').trim(),target:Number.isFinite(tNum)&&String(s.target).trim()!==''?tNum:String(s.target||'').trim(),unit:String(s.unit||'').trim()};
        if(item.op==='between'&&String(s.target_max||'').trim()!==''){const hi=Number(s.target_max);item.target_max=Number.isFinite(hi)?hi:String(s.target_max).trim();}
        return item;
      });
      const analyses=ciDraft.analyses.split(/[,，\s]+/).map(s=>s.trim()).filter(Boolean);
      const corners=ciDraft.corners.split(/[,，\s]+/).map(s=>s.trim()).filter(Boolean);
      const {res}=await callVcs('ci_save',{name:ciDraft.name.trim()||`${scope.cell_label} Testbench CI`,enabled:ciDraft.enabled!==false,tb_cell:ciDraft.tb_cell.trim()||scope.cell_label,tb_file:ciDraft.tb_file.trim()||scope.file_name,tb_netlist:resolveFileText(scope.file_name),support_files:scope.support_files,simulator:ciDraft.simulator==='ngspice'?'ngspice':'spectre',analyses:analyses.length?analyses:['dcOp','ac','tran'],corners:corners.length?corners:['TT'],specs});
      vcsState=res.state;ensureCiDraft({force:true});message=`已保存 Testbench CI（${specs.length} 条验收规则）并生成 GitHub Actions 工作流。`;notify(message);
    }finally{busy=false;render();}
  }

  async function doRunCi({submitSim=false}={}){
    if(busy||!scope)return;
    if(!vcsState?.ci_suite){if(!ciDraft)generateCiDraftFromCurrent();await doSaveCi();}
    busy=true;error='';message='';render();
    try{
      const ms=latestMilestone();
      const {res}=await callVcs('ci_run',{metrics:submitSim?null:(ms?.metrics&&Object.keys(ms.metrics).length?ms.metrics:null),run_id:ms?.run_id||null,corner:(vcsState?.ci_suite?.corners||['TT'])[0]||'TT',trigger:submitSim?'manual_sim':'manual',submit_sim:submitSim});
      vcsState=res.state;const run=res.ci_run;
      message=submitSim&&res.submitted_sim_run?`已向 SpiceOwl 提交远端 Testbench CI 仿真（run_id: ${res.submitted_sim_run.run_id||run?.run_id||'—'}）。`:`Testbench CI 执行完成：${ciBadgeText(run?.status,run?.total?`${run.passed_count}/${run.total}`:'')}。`;
      notify(message,{kind:run?.status==='failed'?'warning':'info'});
    }finally{busy=false;render();}
  }

  function render(){
    if(disposed)return;root.replaceChildren();
    const head=node('header');
    head.append(node('strong','电路版本管理'),row(pill(backendMode==='unavailable'?'读取失败':backendMode==='spiceowl'?'SpiceOwl Git':'本地持久库',backendMode==='spiceowl'?'is-pass':'is-muted'),btn('刷新',()=>refresh(),{disabled:busy||loading})));
    root.append(head);
    if(!scope){root.append(note('打开任意电路原理图或网表后，可在此管理版本快照、AI 大节点 PR、一键回档与 Testbench CI。'),btn('打开 Library Manager',onBrowse));return;}
    root.append(node('p',scope.display_title,'cg-cv-identity'),note(`${scope.subtitle}${vcsState?.git_branch?` · 分支 ${vcsState.git_branch}`:''} · ${vcsState?.revisions?.length||0} 版本 · ${vcsState?.pull_requests?.length||0} PR`));
    if(error)root.append(note(error,'cg-cv-error'));
    if(message)root.append(note(message,'cg-cv-ok'));
    if(loading)root.append(note('正在同步版本与 CI 状态…'));

    if(!vcsState){if(error)root.append(btn('使用浏览器本地版本',()=>refresh({localOnly:true})));return;}
    const tabs=node('nav');tabs.setAttribute('aria-label','电路版本视图');
    for(const [id,label] of [['files','文件'],['history',`历史${vcsState?.revisions?.length?` (${vcsState.revisions.length})`:''}`],['submit',`提交 / PR${vcsState?.pull_requests?.length?` (${vcsState.pull_requests.length})`:''}`],['ci','Testbench CI']]){
      const b=btn(label,()=>{tab=id;inspectDiff=null;render();});b.setAttribute('aria-pressed',String(tab===id));tabs.append(b);
    }
    root.append(tabs);

    const ctx={
      root,scope,vcsState,busy,prDraft,textDiff,testbenchExecutionLabel,notify,btn,isSpiceOwlLive:()=>backendMode==='spiceowl'&&isSpiceOwlLive(),ensureCiDraft,
      doSaveSnapshot,doRollback,doSubmitPr,doUpdatePrStatus,generateCiDraftFromCurrent,doSaveCi,doRunCi,
      getSelectedFile:()=>selectedFile,selectFile:v=>{selectedFile=v;syncEditorFromCanvas({force:true});render();},
      getEditorText:()=>editorText,getEditorBaseline:()=>editorBaseline,isEditorDirty:()=>editorDirty,
      setEditorText:v=>{editorText=v;editorDirty=editorText!==editorBaseline;},
      resetEditorFromCanvas:()=>{syncEditorFromCanvas({force:true});render();},
      getInspectDiff:()=>inspectDiff,openInspectDiff:d=>{inspectDiff=d;diffMode=null;diffExpanded=false;render();},
      closeInspectDiff:()=>{inspectDiff=null;diffMode=null;diffExpanded=false;render();},
      getDiffMode:()=>diffMode,isDiffExpanded:()=>diffExpanded,setDiffView:(m,ex)=>{diffMode=m;diffExpanded=ex;render();},
      saveQuickV1:async()=>{selectedFile=scope.file_name;syncEditorFromCanvas({force:true});await doSaveSnapshot();},
      isPrFormOpen:()=>showPrForm,togglePrForm:()=>{showPrForm=!showPrForm;render();},closePrForm:()=>{showPrForm=false;render();},
      fillPrFromMilestone:()=>{
        const ms=latestMilestone();
        if(!ms){notify('当前库暂无 AI 协同大节点记录，可直接手动填写 PR 信息。',{kind:'warning'});return;}
        Object.assign(prDraft,{version:ms.version||`v${(vcsState?.pull_requests?.length||0)+1}`,title:ms.title,labels:(ms.labels||[]).join(', '),reason_unmet:ms.reason_unmet||'',circuit_changes:ms.circuit_changes||'',body:'',metrics:ms.metrics||{},run_id:ms.run_id||null});
        showPrForm=true;render();
      },
      addCiSpecRow:()=>{ciDraft?.specs.push({metric:'',label:'',op:'>=',target:'',target_max:'',unit:''});render();},
      removeCiSpecRow:idx=>{ciDraft?.specs.splice(idx,1);render();},
      isYamlOpen:()=>showYaml,setYamlOpen:v=>{showYaml=v;},
    };
    if(tab==='files')renderFilesTab(ctx);
    else if(tab==='history')renderHistoryTab(ctx);
    else if(tab==='submit')renderSubmitTab(ctx);
    else renderCiTab(ctx);
  }

  const onCtx=()=>void refresh({silent:true});
  const offSelection=typeof subscribeSelection==='function'?subscribeSelection(onCtx):null;
  const offAdapter=spiceowlAdapter?.subscribe?.(onCtx);
  const offConnector=spiceowlConnector?.subscribe?.(onCtx);
  const offBridge=bridge?.subscribe?.(onCtx);

  let activated=!deferLoad;
  async function activate(){if(disposed)return;activated=true;try{await onActivate();}catch{}await refresh();}
  if(!deferLoad){void refresh();}
  else{scope=resolveCircuitScope(getActiveCircuit,getSelection,getLiveSourceText);syncEditorFromCanvas({force:true});render();void refresh({silent:true});}

  const visibility=deferLoad&&typeof IntersectionObserver!=='undefined'
    ?new IntersectionObserver(entries=>{if(entries.some(i=>i.isIntersecting)&&!activated)void activate();}):null;
  visibility?.observe(root);

  return {
    refresh,activate,getState:()=>vcsState,
    destroy(){visibility?.disconnect();disposed=true;generation++;offSelection?.();offAdapter?.();offConnector?.();offBridge?.();root.remove();css?.remove();},
  };
}
