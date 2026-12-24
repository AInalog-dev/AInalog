import {createLayout} from '../studio/layout.js';
import {mountWorkspaceHub} from '../studio/workspace-hub.js';
import {buildImportedRnlSource,createProjectImporter} from '../studio/project-import.js';
import {snapshotActiveSource} from '../studio/source-snapshot.js';
import {attachSchematicProbeControls} from '../studio/plot-probes.js';
import {
  loadImportedSnapshot,
  mountImportedLayoutActions,
  resolveImportedSchematic,
  saveImportedSnapshot,
} from '../studio/import-actions.js';
import {autoLayoutNetlist} from '../studio/rnl-autolayout/client.js';
import {detectNetlistDialect,hasAuthoredRnlGeometry,summarizeSolvedDocument} from '../studio/rnl-autolayout/prepare.js';
import {whenVisible} from '../studio/lazy-slot.js';
import {importWithRetry} from '../studio/import-retry.js';
import {mountWorkflowLink} from '../studio/workflow-link.js';
import {mountStudioMenuBar} from '../studio/menubar.js';
import {mountSchematicAnnotator} from '../studio/schematic-annotate.js';
import {openOnboardingWizard} from '../studio/onboarding-modal.js';
import {registerSchematicCommentsPlugin} from '../studio/dockview/schematic-comments-plugin.js';
import {isMcpSingleStageMode,readOnboardingPrefs,resolveEffectiveOnboardingPrefs,resolveMcpSingleStageTarget,formatOnboardingSummary} from '../studio/onboarding-prefs.js';
import {installWorkbenchTitleGuard} from '../studio/title.js';
import {mountWorkflowOverlay} from '../studio/workflow-overlay.js';
import {command,isChecked,isEnabled,registerStudioCommand} from '../studio/rnl-commands.js';
import {openSource,showBuilt,adoptSource,isLoading} from '../vendor/rnl-viewer/open.js';
import {doc,current,path,selected} from '../vendor/rnl-viewer/state.js';
import {dirtyPaths,unappliedPaths,resetBuffers,hasBuffer,fileText} from '../vendor/rnl-viewer/edits.js';
import {shell} from '../vendor/rnl-viewer/shell.js';
import {sourceOpened} from '../vendor/rnl-viewer/pool.js';
import {fit,view} from '../vendor/rnl-viewer/drawing.js';
import {hitsAt} from '../vendor/rnl-viewer/hits.js';
import {select as selectRnlObject} from '../vendor/rnl-viewer/selection.js';
import {setPane,setSidebar} from '../vendor/rnl-viewer/panels.js';
import {modal} from '../vendor/rnl-viewer/dialog.js';
import {setBackground} from '../vendor/rnl-viewer/background.js';
import {sha256} from '../core.js';
import {designHash,projectSource,wireSource,restoreLibrarySource} from '../studio/reference-source.js';
import {upgradeRnlText03To04} from '../../../modules/schematic/rnl-compat-upgrade.js';
import {reference,referenceWindow} from './reference.js';
import {mountLibraryManager} from '../library/panel.js';
import {createLibraryClient,formatLibraryName,formatViewLabel} from '../library/model.js';
import {extractInstanceMaster,isVerilogAFile,indexLibraryVerilogAFiles,indexSnapshotVerilogAFiles,resolveVerilogAModel} from '../library/veriloga.js';
import {mountVerilogAPanel,attachSchematicVerilogAJump} from '../studio/veriloga-viewer.js';
import {mountSchematicSidebar} from '../studio/sidebar.js';
import {mountSchematicEditor} from '../studio/schematic-editor/controller.js';
import {createPluginHost} from '../studio/plugins/index.js';
import {createSpiceOwlConnectorManager,loadSpiceOwlSession} from '../remote/spiceowl-connector.js';
import {createSpiceOwlAdapter} from '../remote/spiceowl-adapter.js';
import {createLibraryBridge} from '../remote/library-bridge.js';
import {openSpiceOwlRunWaveforms,watchRunDc} from '../remote/spiceowl-waveforms.js';
import {mountSpiceOwlPanel} from '../../../modules/simulation/spiceowl-panel.js';
import {mountMultiStripView} from '../../../modules/waveforms/strips.js';
import {dispatchSchematicProbe} from '../../../modules/waveforms/probe-dispatch.js';
import {applyDesignVariableEdit,createLiveCoDesignSync,normalizeScopeKey,parseDesignVariables,resolveTrajectoryScope} from '../../../modules/workspace/live-sync.js';
import {buildFiveTOtaSeedState,createLocalCircuitVcsStore} from '../../../modules/workspace/circuit-vcs.js';
import {mountSchematicLiveOverlay} from '../studio/schematic-editor/live-diff.js';
import {confirmLeave} from '../vendor/rnl-viewer/editor.js';
import {enterRoot,opens} from '../vendor/rnl-viewer/subcircuits.js';

const REPO='https://github.com/AInalog-dev/AInalog';
const RUN='ota-5t-ngspice-v2';
const PATH='/five-t-ota.scs';
const signals=[
  {id:'vin',label:'V(vinp)',psf_name:'vinp',unit:'V',quantity:'voltage'},
  {id:'vout',label:'V(vout)',psf_name:'vout',unit:'V',quantity:'voltage'},
  {id:'ir',label:'I(M5:d)',psf_name:'M5:d',unit:'A',quantity:'current'},
].map(s=>({...s,status:'available',analysis:'tran',domain:[0,180e-9]}));

function dialog(title,content) {
  const d=document.createElement('dialog');d.className='demo-dialog';d.setAttribute('aria-label',title);const h=document.createElement('h2');h.textContent=title;
  const close=document.createElement('button');close.textContent='关闭';close.onclick=()=>{d.close();d.remove();};
  d.append(h,content,close);document.body.append(d);d.addEventListener('cancel',()=>d.remove(),{once:true});d.showModal();return d;
}

function ensureStylesheetLink(url){
  const href=String(url);
  const key=href.split(/[?#]/)[0];
  const exists=[...document.querySelectorAll('link[rel="stylesheet"]')].some(item=>String(item.href||'').split(/[?#]/)[0]===key);
  if(exists)return null;
  const css=document.createElement('link');css.rel='stylesheet';css.href=href;document.head.append(css);
  return css;
}

/** Static 5T-OTA workbench demo. A local SpiceOwl Connector session starts only after explicit user authorization. */
export async function mountStudio({ui:providedUI}={}) {
  ensureStylesheetLink(new URL('./style.css',import.meta.url));
  const ui=providedUI||await createLayout();document.body.classList.add('circuitgit-demo');document.title='AInalog';
  const stopTitleGuard=installWorkbenchTitleGuard(document);
  // If booted via vendored RNL index.html?studio=1, replace the vendor menubar with the streamlined host menubar.
  const existingBar=document.getElementById('menubar');
  if(existingBar&&!existingBar.dataset.studioMenubar){
    window.viewer?.menuBar?.(false);
    const replacementBar=document.createElement('nav');
    replacementBar.id='menubar';
    replacementBar.className='menubar';
    replacementBar.setAttribute('role','menubar');
    replacementBar.setAttribute('aria-label','Menu bar');
    existingBar.replaceWith(replacementBar);
    const hostMenuBar=mountStudioMenuBar({
      bar:replacementBar,
      runCommand:command,
      isChecked,
      isEnabled:id=>id==='descend'?opens(selected)!==null:id==='ascend'?path.length>0:isEnabled(id),
      isModalOpen:modal,
    });
    hostMenuBar.show(true);
    if(window.viewer)window.viewer.menuBar=hostMenuBar.show;
  }
  // Dockview can temporarily detach inactive tab containers. Resolve owned controls
  // within their panel roots, including while restoring a saved layout.
  const $=id=>document.getElementById(id)||Object.values(ui.slots).map(slot=>slot.element?.querySelector('#'+id)).find(Boolean);
  const brand=document.querySelector('.studio-brand');
  brand.replaceChildren();const image=document.createElement('img');image.src=new URL('../branding/ainalog.svg',import.meta.url);image.alt='';const brandLabel=document.createElement('span');brandLabel.innerHTML='<em class="brand-ai">AI</em>nalog';brand.append(image,brandLabel);
  $('studio-project').replaceChildren(new Option('5T-OTA · 五管跨导运放','five-t-ota'));$('studio-project').disabled=true;
  $('studio-entry').replaceChildren(new Option('RNL 原理图 (0.18µm BSIM3)','five-t-ota'));$('studio-entry').disabled=true;
  $('studio-run').replaceChildren(new Option('ngspice-47 · v2 优化版','ota-5t-ngspice-v2'));$('studio-run').disabled=true;
  $('studio-identity').textContent='网页模式';$('studio-identity').className='demo-badge';
  const repository=document.createElement('a');repository.href=REPO;repository.target='_blank';repository.rel='noopener';repository.className='demo-link';repository.title='打开 AInalog GitHub 仓库';repository.setAttribute('aria-label','GitHub');repository.innerHTML='<svg viewBox="0 0 16 16" width="14" height="14" fill="currentColor" aria-hidden="true"><path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0 0 16 8c0-4.42-3.58-8-8-8z"/></svg>';$('studio-toolbar').append(repository);
  if(!document.querySelector('link[rel="icon"]')){const fav=document.createElement('link');fav.rel='icon';fav.type='image/svg+xml';fav.href=new URL('../branding/ainalog-small.svg',import.meta.url);document.head.append(fav);}
  ensureStylesheetLink(new URL('../../../modules/waveforms/style.css',import.meta.url));
  const [baseText,otaResults]=await Promise.all([
    fetch(new URL('./five-t-ota.scs',import.meta.url)).then(r=>{if(!r.ok)throw Error('5T-OTA example unavailable');return r.text();}),
    fetch(new URL('./ota-results.json',import.meta.url)).then(r=>r.ok?r.json():null).catch(()=>null),
  ]);
  let source=baseText,hash=await sha256(source),points=null,plotController=null,mode='none',multiStripMount=null;
  const referenceSource=(text=source)=>{
    const coreText=upgradeRnlText03To04(text);
    return {
      name:'five-t-ota.scs',
      path:PATH,
      text,
      temporary:true,
      open:async()=>({path:PATH,text:coreText}),
      read:async requested=>requested===PATH?coreText:null,
      files:new Map([[PATH,()=>new Blob([coreText],{type:'text/plain'})]]),
    };
  };
  let stopStageDc=null,stageDcEpoch=0;
  let activeLibrary=null,importedProject=null,versionSelection=null,libraryVersions=null,switching=false,waveformMount=null,agentStageMount=null,latestAgentStage=null,lastAppliedStageRev=0,referenceObserver=null,onboardingWaves=false,onboardingWaveEpoch=0;
  let parameters={resistance:1000,capacitance:1e-12,stop:12e-9};
  const listeners=new Set();
  let context={project:{id:'five-t-ota',sourceCommit:null},run:{runId:RUN},selection:null,
    file:{path:PATH,currentTextSha256:hash,dirty:false},geometry:{bundleCommit:null,manifestSha256:hash,sourceMatch:true,state:'ready'}};
  const emit=()=>listeners.forEach(fn=>fn(structuredClone(context)));
  const contextAdapter={getContext:()=>structuredClone(context),subscribe(fn){listeners.add(fn);return()=>listeners.delete(fn);}};
  const mapping=()=>({source_commit:null,source:{path:PATH,sha256:hash},geometry:{bundle_commit:null,manifest_sha256:hash,entry_id:'five-t-ota'},
    objects:signals.map(s=>({selector:{name:s.psf_name,kind:'net',scope:'(top)',viewer_source_path:PATH,native_entry_id:'five-t-ota',occurrence_path:[],terminal_name:null},
      status:'available',signal_id:s.id,psf_name:s.psf_name,unit:s.unit,analysis:'tran'}))});
  const jobs=[{run_id:RUN,project_id:'five-t-ota',configuration:'ngspice-47 · AC/TRAN/DC/Noise',state:'verified'}];
  const referenceActive=()=>!activeLibrary&&!switching&&context.file?.path===PATH;
  const requireReference=run=>{if(!referenceActive()||run!==RUN)throw Error('当前原理图没有关联的 5T-OTA 参考仿真结果。');};
  const api={jobs:async()=>({jobs:referenceActive()?jobs:[]}),catalog:async run=>{requireReference(run);return {signals,source_commit:null,csv_sha256:null};},mapping:async run=>{requireReference(run);return mapping();},
    waveform:async(run,id,params)=>{requireReference(run);points ||= reference(parameters);if(!points[id])throw Error('Unknown reference signal');return referenceWindow(points[id],params);}};
  const register=item=>registerStudioCommand({...item,run:()=>Promise.resolve().then(item.run).catch(e=>ui.notify(e.message,{kind:'error'}))});
  const host={version:1,slots:ui.slots,context:contextAdapter,notify:ui.notify,registerCommand:register,
    getRuns:()=>referenceActive()?jobs:[],refresh:async()=>{},selectRun:async id=>{requireReference(id);context.run={runId:id};emit();},
    plot:{attach(controller){plotController=controller;controller.setPlotMode(mode);return()=>controller.destroy();}}};
  const workflowLink=mountWorkflowLink(host);
  window.addEventListener('pagehide',()=>workflowLink.destroy(),{once:true});
  host.spiceowlConnector=createSpiceOwlConnectorManager({win:window});
  const libraryBridge=createLibraryBridge();
  let libraryBridgeTransport=null;
  function syncLibraryBridge(){
    const st=host.spiceowlConnector.getState?.();
    const client=host.spiceowlConnector.getClient?.();
    if(st?.connected&&client&&st?.capabilities?.local_library===true){
      if(libraryBridge.getState().connected&&libraryBridgeTransport===client)return;
      libraryBridgeTransport=client;
      libraryBridge.bind(client,{supported:true});
    }else if(libraryBridge.getState().connected||libraryBridgeTransport){
      libraryBridgeTransport=null;
      libraryBridge.unbind();
    }
  }
  let aiSlot=null,workspaceHub=null,projectImporter=null;
  host.getOnboardingSource=()=>snapshotActiveSource(doc,{hasBuffer,fileText});
  host.prepareOnboardingWaveformSlot=()=>{stopReference();onboardingWaves=true;ui.slots.waveforms.setVisible(true);};
  host.spiceowl=createSpiceOwlAdapter({spiceowlConnector:host.spiceowlConnector,win:window});
  const openExternalLoopback=(url,{popup=false,allowOpener=false,name='spiceowl_window'}={})=>{
    try{
      const u=new URL(url);
      if(u.protocol!=='http:'||!['127.0.0.1','localhost'].includes(u.hostname))throw Error('仅允许打开本机 SpiceOwl 页面。');
      const features=popup?'width=940,height=740,resizable=yes,scrollbars=yes':(allowOpener?'':'noopener');
      const opened=window.open(u.href,popup?name:'_blank',features);
      if(!opened){ui.notify('浏览器拦截了弹出窗口，请允许本页弹出窗口后重试。',{kind:'warning'});return;}
      if(!allowOpener)opened.opener=null;
    }catch(e){ui.notify(e?.message||'无法打开独立窗口',{kind:'warning'});}
  };
  const buildSpiceOwlCircuit=()=>{
    const liveSnap=host.getOnboardingSource?.();
    if(importedProject){
      const wire=importedProject.rnlSnapshot&&importedProject.entryPath
        ?wireSource({path:importedProject.entryPath,rawSnapshot:importedProject.rnlSnapshot})
        :{netlist_text:importedProject.text,support_files:importedProject.supportFiles};
      const metaBits=[
        importedProject.origin==='ssh'?(importedProject.remotePath||importedProject.fileName):importedProject.name,
        importedProject.rnlApplied&&importedProject.rnlStats?`RNL 原图几何（${importedProject.rnlStats.placed||0} 器件 · ${importedProject.rnlStats.wires||0} 连线）`:'',
        importedProject.maestroApplied?'已合并 Maestro 配置':'',
        importedProject.supportCount?`含 ${importedProject.supportCount} 个依赖`:'',
      ].filter(Boolean);
      return {
        label:importedProject.fileName,
        badge:importedProject.origin==='ssh'?`SSH · ${importedProject.sshTarget}`:'本地导入',
        meta:metaBits.join(' · '),
        entryPayload:{
          project_name:importedProject.name||importedProject.fileName,
          ...(importedProject.libName?{library_name:importedProject.libName}:{}),
          cell_name:importedProject.cellName||importedProject.fileName.replace(/\.[^.]+$/,''),
          file_name:importedProject.fileName,
          netlist_text:wire.netlist_text,
          ...(wire.support_files&&Object.keys(wire.support_files).length?{support_files:wire.support_files}:{}),
          ...(importedProject.sshTarget?{ssh_target:importedProject.sshTarget}:{}),
          ...(importedProject.remotePath?{remote_path:importedProject.remotePath}:{}),
        },
      };
    }
    if(activeLibrary){
      const libLabel=formatLibraryName(activeLibrary.library);
      const vaCount=activeLibrary.cell.views?.flatMap(v=>v.files||[]).filter(isVerilogAFile).length||0;
      const meta=[
        `${activeLibrary.bundle.paths.length} 个电路文件`,
        vaCount?'含 Verilog-A 模型':'',
        activeLibrary.cell.requires_external_models?'需匹配远端 PDK 模型':'',
      ].filter(Boolean).join(' · ');
      const entryPath=activeLibrary.view.entry||'circuit.scs';
      const entryName=entryPath.split('/').pop()||'circuit.scs';
      const wire=wireSource(activeLibrary.bundle.source);
      return {
        label:activeLibrary.cell.name,
        badge:libLabel,
        meta,
        entryPayload:{
          project_id:activeLibrary.library.id,
          project_name:activeLibrary.library.name,
          library_id:activeLibrary.library.id,
          library_name:activeLibrary.library.name,
          cell_id:activeLibrary.cell.id,
          cell_name:activeLibrary.cell.name,
          view_id:activeLibrary.view.id,
          entry_path:entryPath,
          file_name:entryName,
          ...wire,
          ...(activeLibrary.bundle.disk?{workspace_ref:{...activeLibrary.bundle.disk.ref}}:{}),
        },
      };
    }
    return {
      label:'5T-OTA · 五管跨导运放',
      badge:'ngspice-47 实跑',
      meta:'0.18 µm BSIM3v3 对称五管 OTA，已验证 AC/TRAN/DC/CMRR/PSRR/Noise 全套指标；可同步到 SpiceOwl 跑商业 PDK。',
      entryPayload:{
        project_id:'five-t-ota',
        project_name:'5T-OTA 五管跨导运放',
        cell_id:'five-t-ota',
        cell_name:'five_t_ota',
        file_name:'five-t-ota.scs',
        netlist_text:liveSnap?.text||source,
      },
    };
  };
  const spiceowlCircuitActions=()=>importedProject
    ? [{label:'更换网表',onClick:()=>projectImporter?.open(importedProject.origin==='ssh'?'ssh':'local')}]
    : activeLibrary
      ? [{label:'切换项目',onClick:()=>libraryManager?.show()},{label:'导入网表',onClick:()=>projectImporter?.open('local')}]
      : [{label:'打开 1G 12-bit ADC',onClick:()=>void host.openProjectCanvas({libraryId:'pipetisar-real',cellId:'TB_PIPE_RS9_N06'})},{label:'导入网表…',onClick:()=>projectImporter?.open('local')}];
  const handleSpiceOwlAskAgent=async req=>{
    const prompt=typeof req?.prompt==='string'&&req.prompt.trim()?req.prompt.trim():'请协助分析当前 SpiceOwl 仿真状态。';
    const kind=['watch_script','watch_script_edit'].includes(req?.action)?'environment':'diagnosis';
    const ctx={
      schema:'ic.simulation.agent-assistance.v1',
      origin:'runtime',
      source:'spiceowl_embed',
      action:String(req?.action||'spiceowl_assist'),
      title:String(req?.title||'SpiceOwl 仿真协作'),
      run_id:req?.run_id||null,
      scope:req?.scope||null,
      project:req?.project||null,
      testbench:req?.testbench||null,
      host_id:req?.host_id||null,
      mode:req?.mode||null,
    };
    return host.requestAgentAssistance({kind,prompt,context:ctx});
  };
  const handleSpiceOwlImportRnl=async(msg,opts={})=>{
    if(!msg||typeof msg.text!=='string'||!msg.text.trim())throw Error('SpiceOwl 未返回有效的 RNL/Spectre 网表文本。');
    if(msg.workspace_ref&&activeLibrary?.bundle?.disk){
      const ref=activeLibrary.bundle.disk.ref;
      if(['workspace_id','library_id','cell_id','view_id'].some(k=>ref[k]!==msg.workspace_ref[k]))return false;
      await refreshWorkingTree(msg.workspace_ref);
      void reportSchematicStatus({actionRevision:Number(opts.actionRevision)||0});
      return true;
    }
    if(msg.edited_file&&activeLibrary?.bundle&&msg.cell_name===activeLibrary.cell.name){
      return applyVersionTextToCanvas(msg,opts);
    }
    const clean=Boolean(msg.clean||opts?.clean);
    const authoredGeom=hasAuthoredRnlGeometry(msg.text);
    const inferredRnl=clean
      ? Boolean(msg.rnl_applied===true&&authoredGeom)
      : (typeof msg.rnl_applied==='boolean'?msg.rnl_applied:authoredGeom);
    return importNetlistProject({
      origin:msg.ssh_target?'ssh':'local',
      projectName:msg.project_name||msg.lib_name||msg.cell_name||msg.file_name||'Agent Circuit',
      libName:msg.lib_name||'',
      cellName:msg.cell_name||'',
      viewName:msg.view_name||'schematic',
      fileName:msg.file_name||(msg.cell_name?`${msg.cell_name}.scs`:'exported_schematic.scs'),
      text:msg.text,
      supportFiles:msg.support_files&&typeof msg.support_files==='object'?msg.support_files:{},
      sshTarget:msg.ssh_target||null,
      remotePath:msg.remote_path||null,
      clean,
      iterationDraft:msg.iteration_draft===true,
      fromSchematic:msg.iteration_draft!==undefined
        ? Boolean(msg.ssh_target&&msg.from_schematic)
        : (clean?inferredRnl:Boolean(msg.from_schematic??inferredRnl)),
      maestroApplied:clean?false:Boolean(msg.maestro_applied),
      maestroConfig:clean?null:(msg.maestro_config||null),
      rnlApplied:inferredRnl,
      rnlStats:inferredRnl?(msg.rnl_stats||null):null,
      warnings:Array.isArray(msg.warnings)?msg.warnings:[],
    },{
      skipConfirm:Boolean(opts?.fromAgent||opts?.skipConfirm),
      fromAgent:Boolean(opts?.fromAgent),
      actionRevision:Number(opts?.actionRevision)||0,
    });
  };
  const mountAgentWaveformStage=(stageRecord,{activeViewId=null}={})=>{
    const dataset=stageRecord?.dataset;
    if(!dataset?.views?.length)return null;
    latestAgentStage=stageRecord;
    const primaryRunId=stageRecord.primary_run_id||dataset.primary_run_id||null;
    const targetViewId=activeViewId||stageRecord.active_view_id||dataset.default_view||dataset.views[0]?.id||null;
    ui.slots.waveforms?.setVisible(true);
    ensureStylesheetLink(new URL('../../../modules/waveforms/style.css',import.meta.url));
    if(agentStageMount&&onboardingWaves){
      agentStageMount.setDataset(dataset,{viewId:targetViewId});
    }else{
      ++onboardingWaveEpoch;
      host.prepareOnboardingWaveformSlot();
      const root=ui.slots.waveforms.element;
      root.classList.remove('wf-panel','wf-minimal');
      root.setAttribute('aria-label',stageRecord.title||'AI 实时波形视图');
      const mounted=mountMultiStripView(root,{
        dataset,
        onCursorChange:ann=>schematicOverlay.setAnnotations(ann),
        onDcAnnotationChange:({data,config})=>schematicOverlay.setDcAnnotation(data,config),
        onOpenRawCatalog:rid=>{
          if(!rid||!host.spiceowl.isConnected())return;
          void handleSpiceOwlOpenWaveforms(rid,null,{returnToStage:latestAgentStage||stageRecord}).catch(err=>{
            ui.notify(`打开原始信号目录失败：${err?.message||err}`,{kind:'warning'});
          });
        },
      });
      if(targetViewId)mounted.setView?.(targetViewId);
      agentStageMount=mounted;
      multiStripMount=mounted;
      waveformMount=mounted;
    }
    const runEl=$('studio-run');
    if(runEl){
      const isGallery=stageRecord.mode==='gallery';
      const tag=isGallery?`AI 精选波形 (${dataset.views.length} 组)`:`AI 实时排查 · ${stageRecord.title||dataset.views[0]?.label||'Waveforms'}`;
      runEl.replaceChildren(new Option(tag,primaryRunId||'agent-stage'));
    }
    const epoch=++stageDcEpoch;
    stopStageDc?.();
    stopStageDc=null;
    agentStageMount.setDcData(null);
    if(primaryRunId&&host.spiceowl.isConnected()){
      const mountRef=agentStageMount;
      void host.spiceowl.runInputs(primaryRunId).then(async inputs=>{
        if(!inputs?.netlist_text||!inputs.design_sha256||epoch!==stageDcEpoch)return;
        const scope={source_sha256:await sha256(inputs.netlist_text),design_sha256:inputs.design_sha256};
        const cat=await host.spiceowl.waveformCatalog(primaryRunId,{allowRemote:false});
        if(epoch!==stageDcEpoch||agentStageMount!==mountRef)return;
        stopStageDc=watchRunDc(host,host.spiceowl,primaryRunId,scope,cat?.signals||[],inputs.bindings,
          data=>mountRef.setDcData(data));
      }).catch(()=>{});
    }
    return agentStageMount;
  };
  const handleSpiceOwlWaveformStage=async({stageRevision=0,runId=null,viewId=null}={})=>{
    if(!host.spiceowl.isConnected())return null;
    if(stageRevision>0&&stageRevision===lastAppliedStageRev&&agentStageMount&&onboardingWaves){
      ui.slots.waveforms?.setVisible(true);
      if(viewId)agentStageMount.setView?.(viewId);
      return agentStageMount;
    }
    const res=await host.spiceowl.waveformStage();
    if(res?.active&&res?.stage?.dataset?.views?.length){
      const rev=Number(res.revision||stageRevision)||0;
      if(rev>0)lastAppliedStageRev=rev;
      return mountAgentWaveformStage(res.stage,{activeViewId:viewId||res.stage.active_view_id||null});
    }
    if(runId)return handleSpiceOwlOpenWaveforms(runId,null);
    return null;
  };
  const handleSpiceOwlOpenWaveforms=async(runId,runMeta,opts={})=>{
    const generation=++onboardingWaveEpoch;
    const waveformHost={...host,prepareOnboardingWaveformSlot(){if(generation!==onboardingWaveEpoch)throw Error('波形打开请求已被新的选择取代。');host.prepareOnboardingWaveformSlot();}};
    const handle=await openSpiceOwlRunWaveforms(waveformHost,host.spiceowl,runId,runMeta);
    if(generation!==onboardingWaveEpoch){handle?.destroy?.();return null;}
    waveformMount=handle;
    const returnStage=opts?.returnToStage||null;
    if(returnStage?.dataset?.views?.length){
      const wfRoot=ui.slots.waveforms.element;
      const bar=document.createElement('div');
      bar.className='wf-stage-return-bar';
      const label=document.createElement('span');
      label.textContent=`当前为 ${runId} 完整原始信号目录`;
      const btn=document.createElement('button');
      btn.type='button';
      btn.className='cd-ms-agent-btn';
      btn.textContent='← 返回 AI 聚焦波形';
      btn.onclick=()=>mountAgentWaveformStage(returnStage);
      bar.append(label,btn);
      wfRoot.prepend(bar);
    }
    const runEl=$('studio-run');
    if(runEl&&runId){
      const label=runMeta?.cell_name?`SpiceOwl · ${runMeta.cell_name} (${runId})`:`SpiceOwl · ${runId}`;
      runEl.replaceChildren(new Option(label,runId));
    }
    return handle;
  };
  const simulationShell=document.createElement('section');simulationShell.className='ic-sim-panel';simulationShell.setAttribute('aria-label','SpiceOwl 仿真工作台');
  const spiceowlPage=document.createElement('div');
  spiceowlPage.className='ic-sim-page';
  spiceowlPage.dataset.page='spiceowl';
  simulationShell.append(spiceowlPage);
  ui.slots.simulation.element.replaceChildren(simulationShell);
  ensureStylesheetLink(new URL('../../../modules/simulation/style.css',import.meta.url));
  async function waitForWorktree(){
    const disk=activeLibrary?.bundle?.disk;
    if(!disk)return;
    do{await disk.queue;}while(disk.saving);
    if(disk.error||activeLibrary?.bundle?.disk!==disk)throw Error('工作树写入未完成或工程已变化，请刷新。');
    if(document.querySelector('.cg-ed-source-dialog[open], [data-unsaved-source]'))
      ui.notify('未应用的源码输入不会纳入仿真。',{kind:'warning'});
  }
  const spiceowlPanel=mountSpiceOwlPanel(spiceowlPage,{
    waitForWorktree,
    adapter:host.spiceowl,
    getActiveCircuit:buildSpiceOwlCircuit,
    circuitActions:spiceowlCircuitActions,
    onRequireConnector:feature=>workspaceHub?.requireConnector(feature),
    onAskAgent:handleSpiceOwlAskAgent,
    onImportRnl:handleSpiceOwlImportRnl,
    onOpenRunWaveforms:handleSpiceOwlOpenWaveforms,
    openExternalUrl:openExternalLoopback,
    notify:ui.notify,
  });
  function renderCircuitSummary(){spiceowlPanel.render();}
  function renderSimulationPage(){spiceowlPanel.render();}
  const offConnectorState=host.spiceowlConnector.subscribe(()=>{
    syncLibraryBridge();
    const connected=host.spiceowlConnector.getState().connected;
    $('studio-identity').textContent=connected?'本机已连接':'网页模式';
    spiceowlPanel.render();
    schematicSidebar?.refresh();
    importedLayoutActions?.update?.();
    workspaceHub?.update();
  });
  syncLibraryBridge();
  function showSpiceOwl(opts={}){
    if(opts.page)spiceowlPanel.setPage?.(opts.page);
    spiceowlPanel.render();
    ui.slots.simulation.setVisible(true);
    if(opts.expand)void spiceowlPanel.expand(opts);
  }
  function showEnvironment(){showSpiceOwl({page:'hosts'});}
  renderSimulationPage();
  let libraryManager=null,verilogaPanel=null,verilogaJump=null,schematicSidebar=null,schematicEditor=null,pluginHost=null,importedLayoutActions=null,aiLoader=null,versionLoader=null;
  let liveSync=null,workflowOverlay=null,schematicOverlay=null,panelReportTimer=null,lastPanelReportSig='',agentSchematicApplying=0;
  const offPanelLayout=ui.onPanelLayoutChange?.(panelState=>{
    const sig=JSON.stringify(panelState||null);
    if(sig===lastPanelReportSig)return;
    lastPanelReportSig=sig;
    clearTimeout(panelReportTimer);
    panelReportTimer=setTimeout(()=>{
      panelReportTimer=null;
      if(host.spiceowl?.isConnected?.())void reportSchematicStatus();
    },400);
  });
  window.addEventListener('pagehide',()=>{clearTimeout(panelReportTimer);stopTitleGuard?.();offPanelLayout?.();workflowOverlay?.destroy();liveSync?.destroy();schematicOverlay?.destroy();offConnectorState?.();spiceowlPanel?.destroy();host.spiceowl?.destroy();verilogaJump?.destroy();verilogaPanel?.destroy();importedLayoutActions?.destroy();projectImporter?.destroy();workspaceHub?.destroy();aiLoader?.dispose();versionLoader?.dispose();pluginHost?.destroy();},{once:true});
  let waveModule=null,waveMountTask=null;
  schematicOverlay=mountSchematicLiveOverlay(document.getElementById('canvas')||document.getElementById('app'));
  host.getDcOccurrence=()=>{
    // A standalone definition entered without an instance has no unique operating point.
    const steps=path.slice(1).map(step=>step.via);
    if(!doc||steps.some(name=>!name)||(!steps.length&&current!==0))return null;
    return {steps,cell:steps.length?doc.levels[current]?.title:null};
  };
  host.setSchematicDcAnnotation=(data,config)=>schematicOverlay.setDcAnnotation(data,config);
  host.setSchematicDcConfig=config=>schematicOverlay.setDcConfig(config);
  host.getSchematicDcState=()=>schematicOverlay.getDcState();
  const INITIAL_REF_SCOPE=Object.freeze({
    libKey:'lib:five-t-ota',
    libLabel:'5T-OTA · 五管跨导运放',
    schematicKey:'five-t-ota',
    schematicLabel:'five-t-ota.scs',
  });
  const knownLibraryDescriptors=()=>(libraryManager?.getLibraries?.()||[]).map(l=>({
    id:l.id,
    name:l.name,
    displayName:formatLibraryName(l),
  }));
  const resolveScopeForDescriptor=(desc,curScope=liveSync?.getScope?.())=>resolveTrajectoryScope(desc,{
    currentScope:curScope,
    knownLibraries:knownLibraryDescriptors(),
  });
  const resolveCoDesignEventScope=(ev,curScope)=>{
    if(!ev||typeof ev!=='object')return null;
    const action=ev.meta?.chipdock_action;
    if(action&&typeof action==='object'){
      const op=String(action.operation||'');
      if(op==='new_project'){
        const p=action.payload||action;
        const scope=resolveScopeForDescriptor({
          origin:p.ssh_target?'ssh':'local',
          libName:p.lib_name||p.library_name||'',
          projectName:p.project_name||'',
          cellName:p.cell_name||'',
          fileName:p.file_name||'',
          remotePath:p.remote_path||'',
          clean:true,
        },curScope);
        const isNewLib=scope.libKey!==curScope?.libKey;
        const isSameSchematic=!isNewLib&&scope.schematicKey===curScope?.schematicKey;
        return {...scope,clear:isNewLib||isSameSchematic};
      }
      if(op==='switch_project'){
        if(action.import_rnl&&typeof action.import_rnl==='object'){
          const ir=action.import_rnl;
          const scope=resolveScopeForDescriptor({
            origin:ir.ssh_target?'ssh':'local',
            libName:ir.lib_name||ir.library_name||'',
            projectName:ir.project_name||'',
            cellName:ir.cell_name||'',
            fileName:ir.file_name||'',
            remotePath:ir.remote_path||'',
          },curScope);
          return {...scope,recordStep:false};
        }
        const rawProj=String(action.project||'').trim();
        const rawLib=String(action.library_id||'').trim();
        const rawCell=String(action.cell_id||'').trim();
        const key=(rawProj||rawCell||rawLib).toLowerCase();
        if(['5t-ota','five-t-ota','five_t_ota','ota','reference'].includes(key)||(rawLib==='basics'&&rawCell==='five-t-ota')){
          return {...INITIAL_REF_SCOPE,recordStep:false};
        }
        if(['1g-adc','adc','pipetisar','pipetisar-real','tb_pipe_rs9_n06'].includes(key)){
          return {...resolveScopeForDescriptor({libraryId:'pipetisar-real',libraryName:'1G 12-bit PIPE–TI–SAR ADC',cellId:'TB_PIPE_RS9_N06',cellName:'TB_PIPE_RS9_N06'},curScope),recordStep:false};
        }
        if(['rc','rc-smoke','rc_smoke'].includes(key)){
          return {...resolveScopeForDescriptor({libraryId:'basics',libraryName:'基础示例电路',cellId:'rc-smoke',cellName:'RC smoke'},curScope),recordStep:false};
        }
        if(rawLib){
          return {...resolveScopeForDescriptor({libraryId:rawLib,cellId:rawCell||''},curScope),recordStep:false};
        }
        const libs=libraryManager?.getLibraries?.()||[];
        for(const lib of libs){
          if(lib.id?.toLowerCase()===key||lib.name?.toLowerCase()===key){
            return {...resolveScopeForDescriptor({libraryId:lib.id,libraryName:formatLibraryName(lib),cellId:rawCell||''},curScope),recordStep:false};
          }
          for(const cell of lib.cells||[]){
            if(cell.id?.toLowerCase()===key||cell.name?.toLowerCase()===key){
              return {...resolveScopeForDescriptor({libraryId:lib.id,libraryName:formatLibraryName(lib),cellId:cell.id,cellName:cell.name},curScope),recordStep:false};
            }
          }
        }
        return {...(curScope||INITIAL_REF_SCOPE),recordStep:false};
      }
      if(op==='load_rnl'){
        const p=action.payload||action;
        return resolveScopeForDescriptor({
          origin:p.ssh_target?'ssh':'local',
          libName:p.lib_name||p.library_name||'',
          projectName:p.project_name||'',
          cellName:p.cell_name||'',
          fileName:p.file_name||'',
          remotePath:p.remote_path||'',
          clean:Boolean(p.clean),
        },curScope);
      }
    }
    if(ev.meta?.import_rnl&&typeof ev.meta.import_rnl==='object'){
      const ir=ev.meta.import_rnl;
      return resolveScopeForDescriptor({
        origin:ir.ssh_target?'ssh':'local',
        libName:ir.lib_name||ir.library_name||'',
        projectName:ir.project_name||'',
        cellName:ir.cell_name||'',
        fileName:ir.file_name||'',
        remotePath:ir.remote_path||'',
      },curScope);
    }
    if(ev.meta?.target_scope&&typeof ev.meta.target_scope==='object'){
      const ts=ev.meta.target_scope;
      return resolveScopeForDescriptor({
        origin:ts.origin||(ts.ssh_target?'ssh':'local'),
        libName:ts.lib_name||ts.library_name||'',
        projectName:ts.project_name||'',
        cellName:ts.cell_name||'',
        fileName:ts.file_name||'',
        remotePath:ts.remote_path||'',
      },curScope);
    }
    if(ev.meta?.apply_netlist&&typeof ev.meta.apply_netlist==='object'){
      const an=ev.meta.apply_netlist;
      if(an.project_name||an.cell_name||an.file_name||an.lib_name){
        return resolveScopeForDescriptor({
          libName:an.lib_name||'',
          projectName:an.project_name||'',
          cellName:an.cell_name||'',
          fileName:an.file_name||'',
        },curScope);
      }
    }
    return null;
  };
  const trajectoryStorage=(()=>{try{return window.localStorage;}catch{return null;}})();
  const INITIAL_REF_SOURCE=source;
  const localVcsStore=createLocalCircuitVcsStore({
    storage:trajectoryStorage,
    seedProvider:({cellKey})=>{
      if(cellKey==='five_t_ota'||cellKey==='five-t-ota'){
        return buildFiveTOtaSeedState(INITIAL_REF_SOURCE,otaResults);
      }
      return null;
    },
  });
  liveSync=createLiveCoDesignSync({
    initialScope:INITIAL_REF_SCOPE,
    seedStepsByLib:{[INITIAL_REF_SCOPE.libKey]:otaResults?.codesign_steps||[]},
    storage:trajectoryStorage,
    resolveEventScope:resolveCoDesignEventScope,
    isHumanEditing:()=>!agentSchematicApplying&&Boolean(dirtyPaths().length||unappliedPaths().length||schematicEditor?.isDirty?.()),
  });
  host.liveSync=liveSync;
  workflowOverlay=mountWorkflowOverlay({doc:document,win:window,liveSync,notify:ui.notify});
  host.workflowOverlay=workflowOverlay;
  host.onLiveCoDesignEvent=ev=>liveSync.pushStep(ev);
  async function handleApplyNetlistPatch(patch){
    const text=typeof patch?.netlist_text==='string'?patch.netlist_text:'';
    if(!text.trim())return false;
    const targetFile=String(patch.file_name||'').trim();
    const targetCell=String(patch.cell_name||'').trim();
    agentSchematicApplying+=1;
    try{
      if(referenceActive()&&(!targetFile||targetFile==='five-t-ota.scs'||targetCell==='five_t_ota')){
        source=text;
        hash=await sha256(source);
        await openSource(referenceSource(source),false,undefined,false,null,null,true);
        schematicEditor?.resetBaselines();
        context={...context,file:{...context.file,currentTextSha256:hash,dirty:false}};emit();
        schematicSidebar?.refresh();
        ui.notify('AI 已实时更新当前 5T-OTA 原理图源码。');
        void reportSchematicStatus({layoutMode:'reference',text:source,sourceSha256:hash});
        return true;
      }
      return await handleSpiceOwlImportRnl({
        text,
        file_name:targetFile||importedProject?.fileName||(targetCell?`${targetCell}.scs`:'agent_circuit.scs'),
        project_name:String(patch.project_name||importedProject?.name||targetCell||'Agent Circuit'),
        lib_name:String(patch.lib_name||importedProject?.libName||''),
        cell_name:targetCell||importedProject?.cellName||'',
        support_files:importedProject?.supportFiles||{},
        ssh_target:importedProject?.sshTarget||null,
        remote_path:importedProject?.remotePath||null,
        from_schematic:true,
      },{fromAgent:true});
    }finally{
      agentSchematicApplying=Math.max(0,agentSchematicApplying-1);
    }
  }
  async function handleEditDesignVarsFromAgent(edits,opts={}){
    const list=Array.isArray(edits)?edits:[];
    if(!list.length)return false;
    let currentText=referenceActive()?source:(importedProject?.text||activeLibrary?.bundle?.text||'');
    if(!currentText){
      ui.notify('当前画布暂无可编辑设计变量的网表。',{kind:'warning'});
      return false;
    }
    const applied=[];
    for(const item of list){
      const name=String(item?.name||'').trim();
      const value=String(item?.value||'').trim();
      if(!name||!value)continue;
      const vars=parseDesignVariables(currentText);
      const found=vars.find(v=>v.name.toLowerCase()===name.toLowerCase()||(v.param&&v.param.toLowerCase()===name.toLowerCase()));
      if(!found)continue;
      currentText=applyDesignVariableEdit(currentText,found,value);
      applied.push(`${found.name}=${value}`);
    }
    if(!applied.length){
      ui.notify('未在当前原理图中匹配到指定设计变量。',{kind:'warning'});
      return false;
    }
    agentSchematicApplying+=1;
    try{
      if(referenceActive()){
        source=currentText;
        hash=await sha256(source);
        await openSource(referenceSource(source),false,undefined,false,null,null,true);
        schematicEditor?.resetBaselines();
        context={...context,file:{...context.file,currentTextSha256:hash,dirty:false}};emit();
      }else if(importedProject){
        const nextSrc=buildImportedRnlSource({
          entryPath:importedProject.entryPath?.replace(/^\//,'')||importedProject.fileName,
          fileName:importedProject.fileName,
          text:currentText,
          supportFiles:importedProject.supportFiles||{},
          rnlSnapshot:importedProject.rnlSnapshot||null,
        });
        await openSource(nextSrc,false,undefined,false,null,null,true);
        importedProject={...importedProject,text:currentText,rnlSnapshot:nextSrc.rawSnapshot||nextSrc.snapshot};
        saveImportedSnapshot(importedProject);
        schematicEditor?.resetBaselines();
        const textHash=await sha256(currentText);
        context={...context,file:{...context.file,currentTextSha256:textHash,dirty:false}};emit();
        fit();
        requestAnimationFrame(()=>{try{fit();}catch{}});
      }else if(activeLibrary?.bundle?.source){
        const snap={...(activeLibrary.bundle.source.rawSnapshot||activeLibrary.bundle.source.snapshot||{})};
        snap[activeLibrary.bundle.source.path]=currentText;
        const nextSrc=projectSource({...activeLibrary.bundle.source,rawSnapshot:snap});
        await openSource(nextSrc,false,undefined,false,null,null,true);
        activeLibrary={...activeLibrary,bundle:{...activeLibrary.bundle,text:currentText,source:nextSrc}};
        schematicEditor?.resetBaselines();
        const textHash=await sha256(currentText);
        context={...context,file:{...context.file,currentTextSha256:textHash,dirty:false}};emit();
        fit();
        requestAnimationFrame(()=>{try{fit();}catch{}});
      }
      schematicSidebar?.refresh();
      syncActiveCircuitToSpiceOwl();
      ui.notify(`AI 已更新设计变量：${applied.join(', ')}（已保留原理图布局坐标并同步至仿真器）。`);
      void reportSchematicStatus({actionRevision:Number(opts?.actionRevision)||0});
      return true;
    }finally{
      agentSchematicApplying=Math.max(0,agentSchematicApplying-1);
    }
  }
  async function applyVersionTextToCanvas(restored,opts={}){
    const text=typeof restored?.text==='string'?restored.text:'';
    if(!text.trim())return false;
    const targetFile=String(restored.file_name||'').trim();
    const targetCell=String(restored.cell_name||'').trim();
    agentSchematicApplying+=1;
    try{
      if(referenceActive()&&(!targetFile||targetFile==='five-t-ota.scs'||targetCell==='five_t_ota'||targetCell==='five-t-ota')){
        source=text;
        hash=await sha256(source);
        await openSource(referenceSource(source),false,undefined,false,null,null,true);
        schematicEditor?.resetBaselines();
        context={...context,file:{...context.file,currentTextSha256:hash,dirty:false}};emit();
        schematicSidebar?.refresh();
        syncActiveCircuitToSpiceOwl();
        if(opts.notifyText)ui.notify(opts.notifyText);
        void reportSchematicStatus({layoutMode:'reference',text:source,sourceSha256:hash,actionRevision:Number(opts.actionRevision)||0});
        return true;
      }
      if(importedProject&&(!targetFile||targetFile===importedProject.fileName||targetCell===importedProject.cellName)){
        const nextSupport=restored.support_files&&typeof restored.support_files==='object'
          ?restored.support_files
          :(importedProject.supportFiles||{});
        const nextSrc=importedProject.entryPath&&importedProject.rnlSnapshot
          ?restoreLibrarySource({path:importedProject.entryPath,rawSnapshot:importedProject.rnlSnapshot},text,nextSupport)
          :buildImportedRnlSource({entryPath:importedProject.entryPath?.replace(/^\//,'')||importedProject.fileName,fileName:importedProject.fileName,text,supportFiles:nextSupport});
        await openSource(nextSrc,false,undefined,false,null,null,true);
        importedProject={...importedProject,text:nextSrc.rawSnapshot[nextSrc.path],supportFiles:nextSupport,rnlSnapshot:nextSrc.rawSnapshot||nextSrc.snapshot};
        saveImportedSnapshot(importedProject);
        schematicEditor?.resetBaselines();
        const textHash=await sha256(text);
        context={...context,file:{...context.file,currentTextSha256:textHash,dirty:false}};emit();
        fit();
        requestAnimationFrame(()=>{try{fit();}catch{}});
        schematicSidebar?.refresh();
        syncActiveCircuitToSpiceOwl();
        if(opts.notifyText)ui.notify(opts.notifyText);
        void reportSchematicStatus({actionRevision:Number(opts.actionRevision)||0});
        return true;
      }
      if(activeLibrary?.bundle?.source&&(!targetCell||targetCell===activeLibrary.cell.name||targetCell===activeLibrary.cell.id)){
        if(activeLibrary.bundle.disk){
          await refreshWorkingTree();
          void reportSchematicStatus({actionRevision:Number(opts.actionRevision)||0});
          return true;
        }
        const nextSrc=restoreLibrarySource(activeLibrary.bundle.source,text,
          restored.support_files??wireSource(activeLibrary.bundle.source).support_files);
        await openSource(nextSrc,false,undefined,false,null,null,true);
        activeLibrary={...activeLibrary,bundle:{...activeLibrary.bundle,text:nextSrc.rawSnapshot[nextSrc.path],source:nextSrc}};
        schematicEditor?.resetBaselines();
        const textHash=await sha256(text);
        context={...context,file:{...context.file,currentTextSha256:textHash,dirty:false}};emit();
        fit();
        requestAnimationFrame(()=>{try{fit();}catch{}});
        schematicSidebar?.refresh();
        syncActiveCircuitToSpiceOwl();
        if(opts.notifyText)ui.notify(opts.notifyText);
        void reportSchematicStatus({actionRevision:Number(opts.actionRevision)||0});
        return true;
      }
      const ok=await handleSpiceOwlImportRnl({
        ...restored,
        text,
        file_name:targetFile||(targetCell?`${targetCell}.scs`:'restored_circuit.scs'),
        project_name:String(restored.project_name||restored.lib_name||targetCell||'Restored Circuit'),
        lib_name:String(restored.lib_name||''),
        cell_name:targetCell,
        from_schematic:true,
      },{fromAgent:Boolean(opts.fromAgent),actionRevision:Number(opts.actionRevision)||0});
      if(ok&&opts.notifyText)ui.notify(opts.notifyText);
      return ok;
    }finally{
      agentSchematicApplying=Math.max(0,agentSchematicApplying-1);
    }
  }
  async function handleChipDockAction(action){
    if(!action||typeof action!=='object')return false;
    const op=String(action.operation||'');
    const actionRevision=Number.isInteger(Number(action.revision))&&Number(action.revision)>0?Number(action.revision):0;
    if(op==='plugin.run'){
      if(!pluginHost)throw Error('插件宿主尚未就绪。');
      const invocationId=String(action.invocation_id||action.invocationId||'');
      const pluginId=String(action.plugin_id||action.pluginId||'');
      const actionId=String(action.action_id||action.actionId||'');
      let result;
      try{
        result=await pluginHost.runAgent({
          pluginId,
          actionId,
          options:action.options&&typeof action.options==='object'?action.options:{},
          target:action.target??null,
          invocationId:invocationId||null,
          apply:action.apply!==false,
        });
        if(result.applied){
          syncActiveCircuitToSpiceOwl();
          void reportSchematicStatus({actionRevision});
        }
      }catch(error){
        const message=String(error?.message||error||'插件运行失败。');
        result={
          status:'error',
          applied:false,
          invocationId:invocationId||null,
          pluginId,
          actionId,
          summary:'',
          warnings:[],
          error:{code:String(error?.code||'plugin_failed'),message},
          elapsedMs:0,
        };
        ui.notify(`AI 运行插件失败：${message}`,{kind:'warning'});
      }
      await reportPluginResult({
        invocation_id:result.invocationId||invocationId||'',
        plugin_id:pluginId,
        action_id:actionId,
        status:result.status,
        applied:Boolean(result.applied),
        summary:result.summary||'',
        warnings:result.warnings||[],
        ...(result.report?{report:result.report}:{}),
        ...(result.annotations?{annotations:result.annotations}:{}),
        ...(result.target?{target:result.target}:{}),
        ...(result.diff?{diff:result.diff}:{}),
        ...(result.error?{error:result.error}:{}),
        elapsed_ms:Number(result.elapsedMs)||0,
        revision:actionRevision,
      });
      return Boolean(result.applied);
    }
    if(op==='rollback_version'){
      const ok=await applyVersionTextToCanvas(action.payload||action,{
        fromAgent:true,
        actionRevision,
        notifyText:`AI 已将电路回档至 ${action.target_version||action.target_rev_id||'历史版本'} 并刷新原理图。`,
      });
      void libraryVersions?.refresh?.({silent:true});
      return ok;
    }
    if(op==='vcs_updated'){
      void libraryVersions?.refresh?.({silent:true});
      return true;
    }
    if(op==='new_project'){
      agentSchematicApplying+=1;
      try{
        return await handleSpiceOwlImportRnl({...(action.payload||action),clean:true},{fromAgent:true,clean:true,actionRevision});
      }finally{
        agentSchematicApplying=Math.max(0,agentSchematicApplying-1);
      }
    }
    if(op==='load_rnl'){
      agentSchematicApplying+=1;
      try{
        return await handleSpiceOwlImportRnl(action.payload||action,{fromAgent:true,actionRevision});
      }finally{
        agentSchematicApplying=Math.max(0,agentSchematicApplying-1);
      }
    }
    if(op==='switch_project'){
      if(action.import_rnl?.text){
        return handleSpiceOwlImportRnl(action.import_rnl,{fromAgent:true,actionRevision});
      }
      const rawProj=String(action.project||'').trim();
      const rawLib=String(action.library_id||'').trim();
      const rawCell=String(action.cell_id||'').trim();
      const key=(rawProj||rawCell||rawLib).toLowerCase();
      if(['5t-ota','five-t-ota','five_t_ota','ota','reference'].includes(key)||(rawLib==='basics'&&rawCell==='five-t-ota')){
        return openReference({skipConfirm:true,actionRevision});
      }
      if(['1g-adc','adc','pipetisar','pipetisar-real','tb_pipe_rs9_n06'].includes(key)){
        return host.openProjectCanvas({libraryId:'pipetisar-real',cellId:'TB_PIPE_RS9_N06',skipConfirm:true});
      }
      if(['rc','rc-smoke','rc_smoke'].includes(key)){
        return host.openProjectCanvas({libraryId:'basics',cellId:'rc-smoke',skipConfirm:true});
      }
      if(rawLib){
        return host.openProjectCanvas({libraryId:rawLib,cellId:rawCell||null,skipConfirm:true});
      }
      await libraryManager?.ensureLoaded?.().catch(()=>{});
      const libs=libraryManager?.getLibraries?.()||[];
      for(const lib of libs){
        if(lib.id?.toLowerCase()===key||lib.name?.toLowerCase()===key){
          return host.openProjectCanvas({libraryId:lib.id,cellId:rawCell||null,skipConfirm:true});
        }
        for(const cell of lib.cells||[]){
          if(cell.id?.toLowerCase()===key||cell.name?.toLowerCase()===key){
            return host.openProjectCanvas({libraryId:lib.id,cellId:cell.id,skipConfirm:true});
          }
        }
      }
      ui.notify(`未在内置库中找到「${rawProj||rawCell}」；若是远端 Virtuoso/SSH 电路，请使用 spiceowl_library_open 打开。`,{kind:'warning'});
      return false;
    }
    if(op==='edit_design_vars'){
      return handleEditDesignVarsFromAgent(action.edits,{actionRevision});
    }
    if(op==='sync_to_sim'){
      await waitForWorktree();
      const activeCircuit=buildSpiceOwlCircuit();
      if(action.design_sha256&&action.design_sha256!==context.file?.designSha256){
        ui.notify('画布与请求的设计版本不一致，请先刷新。',{kind:'warning'});
        return false;
      }
      if(activeCircuit?.entryPayload&&host.spiceowl.isConnected()){
        await host.spiceowl.syncCircuit(activeCircuit.entryPayload);
        await spiceowlPanel.refresh({silent:true});
        ui.notify(`已将「${activeCircuit.label}」同步到仿真面板。`);
        return true;
      }
      return false;
    }
    if(op==='open_waveforms'){
      ui.slots.waveforms?.setVisible(true);
      if(isMcpSingleStageMode(resolveEffectiveOnboardingPrefs()))ui.markAgentScheduledPanel?.('waveforms');
      const isLiveStage=Number(action.stage_revision)>0||action.mode==='debug'||action.mode==='gallery';
      if(isLiveStage&&host.spiceowl.isConnected()){
        await handleSpiceOwlWaveformStage({
          stageRevision:Number(action.stage_revision)||0,
          runId:action.run_id||null,
          viewId:action.active_view_id||action.view_id||null,
        });
        return true;
      }
      if(action.run_id&&host.spiceowl.isConnected()){
        await handleSpiceOwlOpenWaveforms(action.run_id,null);
        return true;
      }
      if(action.view_id){
        if(referenceActive())await mountReferenceWaves();
        multiStripMount?.setView?.(action.view_id,{compare:typeof action.compare_prev==='boolean'?action.compare_prev:null});
        return true;
      }
      return false;
    }
    if(op==='set_dc_annotation'){
      ui.slots.schematic?.setVisible(true);
      if(isMcpSingleStageMode(resolveEffectiveOnboardingPrefs()))ui.markAgentScheduledPanel?.('schematic');
      const patch={};
      if(typeof action.enabled==='boolean')patch.enabled=action.enabled;
      if(action.preset)patch.preset=action.preset;
      schematicOverlay.setDcConfig(patch);
      return true;
    }
    const PANEL_PRESETS={
      chat_only:{open:['ai'],close:['schematic','simulation','waveforms','veriloga','versions'],focus:'ai'},
      schematic:{open:['schematic','ai'],close:['simulation','waveforms','veriloga','versions'],focus:'schematic'},
      simulate:{open:['schematic','simulation','ai'],close:['waveforms','veriloga','versions'],focus:'simulation'},
      analyze:{open:['schematic','waveforms','ai'],close:['simulation','veriloga','versions'],focus:'waveforms'},
      waveforms:{open:['waveforms','ai'],close:['schematic','simulation','veriloga','versions'],focus:'waveforms'},
    };
    const PANEL_OPEN_ORDER=['schematic','waveforms','simulation','ai','veriloga','versions'];
    const openPanelById=(panel,opts={})=>{
      const id=String(panel||'');
      if(id==='schematic'){
        const wasHidden=!ui.slots.schematic?.isVisible?.();
        ui.slots.schematic?.setVisible(true);
        if(wasHidden)requestAnimationFrame(()=>{try{fit();}catch{}});
      }else if(id==='simulation'){
        showSpiceOwl(opts.spiceowlPage?{page:opts.spiceowlPage}:{});
      }else if(id==='waveforms'){
        ui.slots.waveforms?.setVisible(true);
        if(referenceActive())void mountReferenceWaves();
      }else if(id==='ai'){
        ui.slots.ai?.setVisible(true);
        void aiLoader.ensure();
      }else if(id==='veriloga'){
        ui.slots.veriloga?.setVisible(true);
        syncAvailableVerilogA();
      }else if(id==='versions'){
        ui.slots.versions?.setVisible(true);
        void versionLoader.ensure();
      }else if(id==='library_manager'){
        libraryManager?.show();
      }else if(id==='import_local'){
        projectImporter?.openLocal();
      }else if(id==='import_ssh'){
        projectImporter?.openSsh();
      }
      if(opts.byAgent&&isMcpSingleStageMode(resolveEffectiveOnboardingPrefs())){
        ui.markAgentScheduledPanel?.(id);
      }
    };
    const closePanelById=panel=>{
      const id=String(panel||'');
      if(id==='library_manager'){libraryManager?.close?.();libraryManager?.hide?.();return;}
      if(typeof ui.closePanel==='function')ui.closePanel(id);
      else ui.slots[id]?.setVisible?.(false);
    };
    if(op==='focus_panel'){
      openPanelById(action.panel,{spiceowlPage:action.spiceowl_page||'',byAgent:true});
      void reportSchematicStatus({actionRevision});
      return true;
    }
    if(op==='manage_panels'){
      const spiceowlPage=typeof action.spiceowl_page==='string'?action.spiceowl_page:'';
      if(isMcpSingleStageMode(resolveEffectiveOnboardingPrefs())){
        const target=resolveMcpSingleStageTarget(action,PANEL_PRESETS);
        if(target)openPanelById(target,{spiceowlPage,byAgent:true});
        void reportSchematicStatus({actionRevision});
        return true;
      }
      const allowCloseAi=Boolean(action.allow_close_ai);
      const explicitOpen=Array.isArray(action.open)?action.open.map(String):[];
      const explicitClose=Array.isArray(action.close)?action.close.map(String):[];
      const presetKey=typeof action.preset==='string'?action.preset:'';
      let defaultFocus='';
      if(action.reset_layout===true||presetKey==='full'){
        ui.resetLayout?.();
        void aiLoader.ensure();
        if(referenceActive())void mountReferenceWaves();
        if(spiceowlPage)showSpiceOwl({page:spiceowlPage});
      }else if(presetKey&&PANEL_PRESETS[presetKey]){
        const spec=PANEL_PRESETS[presetKey];
        ui.exitMaximized?.();
        const openSet=new Set([...spec.open,...explicitOpen]);
        for(const id of spec.close){
          if(!openSet.has(id))closePanelById(id);
        }
        const ordered=[...PANEL_OPEN_ORDER.filter(id=>spec.open.includes(id)),...spec.open.filter(id=>!PANEL_OPEN_ORDER.includes(id))];
        for(const id of ordered)openPanelById(id,{spiceowlPage});
        defaultFocus=spec.focus||'';
      }
      if(action.restore===true){
        ui.exitMaximized?.();
      }
      if(explicitClose.length){
        const openSet=new Set(explicitOpen);
        for(const id of explicitClose){
          if(openSet.has(id))continue;
          if(id==='ai'&&!allowCloseAi)continue;
          closePanelById(id);
        }
      }
      if(explicitOpen.length){
        ui.exitMaximized?.();
        const ordered=[...PANEL_OPEN_ORDER.filter(id=>explicitOpen.includes(id)),...explicitOpen.filter(id=>!PANEL_OPEN_ORDER.includes(id))];
        for(const id of ordered)openPanelById(id,{spiceowlPage});
      }
      if(typeof action.maximize==='string'&&action.maximize){
        openPanelById(action.maximize,{spiceowlPage});
        ui.setPanelMaximized?.(action.maximize,true);
      }else{
        const targetFocus=(typeof action.focus==='string'&&action.focus)||defaultFocus;
        if(targetFocus)openPanelById(targetFocus,{spiceowlPage});
      }
      void reportSchematicStatus({actionRevision});
      return true;
    }
    return false;
  }
  liveSync.onSchematicStep(ev=>{
    schematicOverlay.showChanges(ev.changes||[],{title:ev.title});
    if(ev.meta?.import_rnl?.text){
      void handleSpiceOwlImportRnl(ev.meta.import_rnl,{fromAgent:true}).catch(err=>{
        ui.notify(`AI 同步远端原理图失败：${err?.message||err}`,{kind:'warning'});
      });
      return;
    }
    if(ev.meta?.chipdock_action){
      void handleChipDockAction(ev.meta.chipdock_action).catch(err=>{
        ui.notify(`AI 工作台操作失败：${err?.message||err}`,{kind:'warning'});
      });
      return;
    }
    if(ev.meta?.apply_netlist?.netlist_text){
      void handleApplyNetlistPatch(ev.meta.apply_netlist).catch(err=>{
        ui.notify(`AI 更新网表失败：${err?.message||err}`,{kind:'warning'});
      });
      return;
    }
    if(ev.meta?.reload_circuitgit_entry&&host.spiceowlConnector.getState().connected){
      const soClient=host.spiceowlConnector.getClient();
      if(soClient){
        void soClient.request('/api/library/circuitgit-entry',{timeout:10000}).then(res=>{
          if(res?.active&&res.entry?.netlist_text){
            void handleSpiceOwlImportRnl({
              text:res.entry.netlist_text,
              file_name:res.entry.file_name,
              project_name:res.entry.project_name,
              lib_name:res.entry.library_name||'',
              cell_name:res.entry.cell_name||'',
              view_name:res.entry.view_name||'schematic',
              support_files:res.entry.support_files,
              ssh_target:res.entry.ssh_target,
              remote_path:res.entry.remote_path,
              from_schematic:Boolean(res.entry.from_schematic??true),
              maestro_applied:Boolean(res.entry.maestro_applied),
              maestro_config:res.entry.maestro_config||null,
              rnl_applied:typeof res.entry.rnl_applied==='boolean'?res.entry.rnl_applied:undefined,
              rnl_stats:res.entry.rnl_stats||null,
            },{fromAgent:true}).catch(()=>{});
          }
        }).catch(()=>{});
      }
    }
  });
  liveSync.onWorkbenchAction(ev=>{
    if(ev.meta?.chipdock_action){
      void handleChipDockAction(ev.meta.chipdock_action).catch(err=>{
        ui.notify(`AI 工作台操作失败：${err?.message||err}`,{kind:'warning'});
      });
    }
  });
  liveSync.onSimulationStep(()=>{
    if(host.spiceowl.isConnected())void spiceowlPanel.refresh({silent:true});
  });
  liveSync.onWaveformStep(ev=>{
    const wf=ev.waveforms||{};
    const isLiveStage=Number(wf.stage_revision)>0||wf.mode==='debug'||wf.mode==='gallery';
    if(isLiveStage&&host.spiceowl.isConnected()){
      ui.slots.waveforms?.setVisible(true);
      void handleSpiceOwlWaveformStage({
        stageRevision:Number(wf.stage_revision)||0,
        runId:wf.run_id||null,
        viewId:wf.view_id||null,
      }).catch(()=>{});
      return;
    }
    if(wf.run_id&&host.spiceowl.isConnected()){
      ui.slots.waveforms?.setVisible(true);
      void handleSpiceOwlOpenWaveforms(wf.run_id,wf.run||null).catch(()=>{});
      return;
    }
    if(wf.view_id){
      ui.slots.waveforms?.setVisible(true);
      const applyView=()=>multiStripMount?.setView?.(wf.view_id,{compare:typeof wf.compare_prev==='boolean'?wf.compare_prev:null});
      if(multiStripMount)applyView();
      else if(referenceActive())void mountReferenceWaves().then(applyView).catch(()=>{});
    }
  });
  async function mountReferenceWaves(){
    if(waveformMount||multiStripMount||!referenceActive()||onboardingWaves)return;
    if(waveMountTask)return waveMountTask;
    waveMountTask=(async()=>{
      if(!referenceActive()||waveformMount||multiStripMount||onboardingWaves)return;
      if(otaResults?.views?.length){
        const root=ui.slots.waveforms.element;
        root.classList.remove('wf-panel','wf-minimal');
        root.setAttribute('aria-label','5T-OTA 多维度性能波形');
        multiStripMount=mountMultiStripView(root,{
          dataset:otaResults,
          onCursorChange:ann=>schematicOverlay.setAnnotations(ann),
          onDcAnnotationChange:({data,config})=>schematicOverlay.setDcAnnotation(data,config),
          onToggleProbe:kind=>{
            if(mode===kind){setMode('none');ui.notify('已退出探针。');}
            else{setMode(kind);ui.notify(kind==='voltage'?'电压探针：点击原理图节点查看 TRAN 波形（或直接右键节点绘图）；Esc 退出。':'电流探针：点击原理图器件查看电流与工作点；Esc 退出。');}
          },
        });
        multiStripMount.setPlotMode?.(mode);
        waveformMount=multiStripMount;
        return;
      }
      waveModule ||= await importWithRetry(()=>import('../studio/dockview/waveforms.js'),new URL('../studio/dockview/waveforms.js',import.meta.url));
      if(!referenceActive()||waveformMount||onboardingWaves)return;
      waveformMount=waveModule.mount(host,{api,labels:{loaded:'已加载 5T-OTA 参考仿真数据。',
        catalog:'5T-OTA 仿真信号。',provenance:'ngspice-47 BSIM3v3 5T-OTA reference',
        measurement:'线性插值',dataNote:'由本机 ngspice-47 实跑提取。'}});
      if(!otaResults?.views?.length)showReferenceTraces();
    })();
    try{await waveMountTask;}finally{waveMountTask=null;}
  }
  const panelError=error=>ui.notify('面板加载失败：'+error.message,{kind:'warning'});
  const showWaves=shown=>{if(shown)void mountReferenceWaves().catch(panelError);};
  ui.slots.waveforms.onVisibility?.(showWaves);showWaves(ui.slots.waveforms.isVisible());

  const canOnboardingProbe=()=>onboardingWaves&&Boolean(waveformMount?.canProbe?.());
  const canReferenceProbe=()=>referenceActive()&&!onboardingWaves&&Boolean(multiStripMount||plotController||otaResults?.views?.length);
  function setMode(value){
    if(value!=='none'&&!canOnboardingProbe()&&!canReferenceProbe()){
      const reason=onboardingWaves?waveformMount?.probeStatus?.()?.reason:null;
      throw Error(reason||'当前波形未建立电路节点映射，请先打开对应仿真波形或从「+ 信号」列表添加曲线。');
    }
    mode=value;
    plotController?.setPlotMode(value);
    multiStripMount?.setPlotMode?.(value);
    if(onboardingWaves)waveformMount?.controller?.setPlotMode?.(value);
    const canvasEl=document.getElementById('canvas');
    if(canvasEl)canvasEl.style.cursor=value==='none'?'':'crosshair';
    $('studio-plot-state').hidden=value==='none';
    $('studio-plot-state').textContent=value==='voltage'?'电压探针 · 点击节点 (Esc退出)':value==='current'?'电流探针 · 点击器件 (Esc退出)':'';
  }
  const probeSchematicObject=(object,probeKind,{direct=false}={})=>dispatchSchematicProbe({
    object,
    probeKind,
    direct,
    doc,
    occurrencePath:path.slice(1).map(step=>step.via),
    levelTitle:current===0?'(top)':doc?.levels?.[current]?.title,
    referencePath:PATH,
    isDirty:Boolean(dirtyPaths().length||unappliedPaths().length),
    isLiveRun:onboardingWaves,
    isReference:referenceActive(),
    waveformMount,
    multiStripMount:()=>multiStripMount,
    plotController:()=>plotController,
    ensureReferenceWaves:mountReferenceWaves,
    showWaveforms:()=>ui.slots.waveforms.setVisible(true),
    onLiveSelection:sel=>{context.selection=sel;emit();},
    onReferenceSelection:sel=>{context.selection=sel;emit();plotController?.onSelection(contextAdapter.getContext());},
    notify:ui.notify,
  });
  for(const [value,label] of [['voltage','电压探针：点击节点'],['current','电流探针：点击器件']])register({id:'plot.'+value,menu:'plot',label,enabled:()=>canReferenceProbe()||canOnboardingProbe(),run:async()=>{
    if(canOnboardingProbe()){ui.slots.waveforms.setVisible(true);waveformMount.controller.openWindow();setMode(value);ui.notify(value==='voltage'?'远端波形电压探针：点击原理图节点（或直接右键节点绘图）；Esc 退出。':'远端波形电流探针：点击原理图器件（或直接右键器件绘图）；Esc 退出。');return;}
    if(!canReferenceProbe())throw Error('当前波形未建立电路节点映射。');
    ui.slots.waveforms.setVisible(true);await mountReferenceWaves();
    if(plotController)plotController.openWindow();
    setMode(value);
    ui.notify(value==='voltage'?'电压探针已开启：点击节点（如 vinp / vout / tail）在 TRAN 中高亮查看，或随时右键节点直接绘图；Esc 退出。':'电流探针已开启：点击晶体管（M1–M5 / Mb）查看电流与工作点；Esc 退出。');
  },checked:()=>mode===value});
  register({id:'plot.exit',menu:'plot',label:'退出探针',enabled:()=>mode!=='none',run:()=>setMode('none')});
  register({id:'window.reset',menu:'window',label:'恢复默认布局',run:()=>ui.resetLayout()});
  register({id:'project.source',menu:'project',label:'查看 / 编辑网表源码…',run:()=>showSource()});
  register({id:'help.onboarding',menu:'help',label:'新手偏好向导…',run:()=>launchOnboarding({force:true})});
  register({id:'window.help.demo',menu:'help',label:'关于 AInalog',run:()=>showGuide()});
  attachSchematicProbeControls({
    canvasHost:document.getElementById('canvas'),
    getDoc:()=>doc,
    getCurrentLevel:()=>current,
    getSelected:()=>selected,
    getView:()=>view,
    hitsAt,
    selectObject:selectRnlObject,
    fit,
    getMode:()=>mode,
    setMode,
    canProbeNow:()=>canReferenceProbe()||canOnboardingProbe(),
    onProbe:probeSchematicObject,
    notify:ui.notify,
  });
  function showSource(){
    if(schematicEditor){schematicEditor.openSourceEditor();return;}
    const area=document.createElement('textarea');area.readOnly=true;area.value=activeLibrary?activeLibrary.bundle.text:importedProject?importedProject.text:source;dialog(activeLibrary?activeLibrary.cell.name+' · '+formatViewLabel(activeLibrary.view):importedProject?importedProject.label:'当前网表源码',area);
  }
  function showGuide(){const e=document.createElement('div');e.className='demo-section';e.innerHTML=`<p><strong>AInalog 网页工作台</strong>提供完整的原理图（RNL）、电路库、波形探针、远端 SSH 仿真（SpiceOwl）与 AI 助手（Codex / Claude / Gemini / ACP / MCP）动态多窗协作体验。</p><p><strong>免安装功能</strong>：直接浏览电路库、查看与编辑原理图、点选参考波形并体验游标测量。</p><p><strong>复用本机 SpiceOwl Connector</strong>：AInalog 直接复用 <strong>SpiceOwl Connector</strong>（<code>127.0.0.1:8765</code> / <code>spiceowl://start</code>），无需额外下载第二套连接器。装过 SpiceOwl 连接器的电脑点顶栏「连接本机」即可直接授权秒连。</p><p><a href="https://spiceowl-dev.github.io/spiceowl/workflow.html" target="_blank" rel="noopener">SpiceOwl Connector 安装与使用说明 ↗</a></p>`;dialog('AInalog 使用说明',e);}
  $('studio-source-button').disabled=false;
  $('studio-source-button').onclick=showSource;
  verilogaPanel=mountVerilogAPanel({
    slot:ui.slots.veriloga,
    loadLibraryFile:async(path,entry)=>{
      if(typeof libraryManager?.readFile==='function'){
        return libraryManager.readFile(path,{libraryId:entry?.libraryId||null,cellId:entry?.cellId||null});
      }
      const client=libraryManager?.getClient?.()||createLibraryClient();
      const bundle=await client.loadView({id:'veriloga',kind:'veriloga',label:'Verilog-A',entry:path,files:[path]});
      return bundle.text;
    },
    notify:ui.notify,
  });
  function syncAvailableVerilogA(){
    if(importedProject){
      const snap=Object.create(null);
      if(importedProject.rnlSnapshot)Object.assign(snap,importedProject.rnlSnapshot);
      if(importedProject.supportFiles){
        for(const [k,v] of Object.entries(importedProject.supportFiles)){
          if(!Object.hasOwn(snap,k)&&!Object.hasOwn(snap,'/'+k))snap[k]=v;
        }
      }
      if(importedProject.fileName&&isVerilogAFile(importedProject.fileName)&&typeof importedProject.text==='string'){
        snap[importedProject.fileName]=importedProject.text;
      }
      const idx=indexSnapshotVerilogAFiles(snap,{origin:importedProject.origin==='ssh'?`SSH · ${importedProject.sshTarget||''}`:'本地导入'});
      verilogaPanel.setAvailableModels(idx.list);
      return;
    }
    const libs=libraryManager?.getLibraries?.()||[];
    if(!libs.length){verilogaPanel.setAvailableModels([]);return;}
    const preferred=activeLibrary?.library?.id||null;
    const idx=indexLibraryVerilogAFiles(libs,preferred);
    const scoped=preferred?idx.list.filter(item=>item.libraryId===preferred):idx.list;
    verilogaPanel.setAvailableModels(scoped.length?scoped:idx.list);
  }
  const remoteLibraryAdapter={
    isConnected:()=>Boolean(host.spiceowlConnector.getState().connected),
    subscribe:fn=>host.spiceowlConnector.subscribe(fn),
    onConnect:()=>connectDirect(),
    async listHosts(){
      const rows=[];
      const seenTargets=new Set();
      if(!host.spiceowlConnector.getState().connected)return rows;
      const c=host.spiceowlConnector.getClient();
      if(c){
        const hostRes=await c.request('/api/hosts',{timeout:10000}).catch(()=>null);
        const list=Array.isArray(hostRes?.hosts)?hostRes.hosts:[];
        for(const h of list){
          if(!h?.host_id)continue;
          const target=String(h.ssh_target||h.host_id);
          seenTargets.add(target);
          const verified=(h.last_probe?.identity?.verified)?'✓ ':'';
          rows.push({
            value:h.host_id,
            host_id:h.host_id,
            ssh_target:target,
            label:`${verified}${h.label||h.host_id}${h.label&&h.label!==target?` (${target})`:''}`,
          });
        }
      }
      const aliasRes=await host.spiceowlConnector.listSshAliases().catch(()=>null);
      for(const item of aliasRes?.hosts||aliasRes?.aliases||[]){
        const alias=typeof item==='string'?item:item?.alias;
        if(!alias||seenTargets.has(alias))continue;
        seenTargets.add(alias);
        rows.push({value:alias,ssh_target:alias,label:`${alias} (~/.ssh/config)`});
      }
      return rows;
    },
    openSshSetup:opts=>host.spiceowlConnector.openSshSetup(opts),
    browse:args=>host.spiceowlConnector.browseRemoteNetlists(args),
    exportSchematic:args=>host.spiceowlConnector.exportRemoteSchematic(args),
    importNetlist:args=>host.spiceowlConnector.importRemoteNetlist(args),
    onImportRemote:payload=>importNetlistProject(payload),
  };
  libraryManager=mountLibraryManager({
    toolbar:$('studio-toolbar'),
    libraryPane:$('pane-files'),
    bridge:libraryBridge,
    onConnect:()=>void connectDirect(),
    onMutated:event=>{
      syncAvailableVerilogA();
      schematicSidebar?.refresh();
      if(event?.operation==='create_library'&&event?.args?.library_id){
        const newLibId=String(event.args.library_id).trim();
        const newLibLabel=String(event.args.name||newLibId).trim()||newLibId;
        liveSync.setProjectScope({
          libKey:'lib:'+normalizeScopeKey(newLibId),
          libLabel:newLibLabel,
          schematicKey:'',
          schematicLabel:'',
        },{clear:true});
      }else if(['delete_library','delete_cell','delete_view'].includes(event?.operation)&&activeLibrary){
        const a=event.args||{};
        const matchesLib=activeLibrary.library?.id===a.library_id;
        const matchesCell=!a.cell_id||activeLibrary.cell?.id===a.cell_id;
        const matchesView=!a.view_id||activeLibrary.view?.id===a.view_id;
        if(matchesLib&&matchesCell&&matchesView){
          ui.notify('当前画布打开的电路库对象已从本机电路库删除；画布仍保留当前内存快照。',{kind:'warning'});
          const note=$('studio-native-note');
          if(note&&!note.textContent.includes('已从本机库删除'))note.textContent+=' · 已从本机库删除';
        }
      }
    },
    onOpen:openLibrary,
    onOpenVerilogA:async value=>{
      syncAvailableVerilogA();
      return verilogaPanel.openModel({
        path:value.path,
        text:value.text,
        moduleName:value.view?.moduleName||null,
        libraryId:value.view?.sourceLibraryId||value.library?.id||null,
        origin:value.library?.name||'',
        siblings:value.siblings,
      },{reveal:true});
    },
    onReference:openReference,
    getReferenceSource:()=>source,
    onImportLocal:()=>projectImporter?.openLocal(),
    remoteLibrary:remoteLibraryAdapter,
    onSelection:value=>{versionSelection=value;emit();},
    notify:ui.notify,
  });
  const resolveVerilogAByMaster=masterName=>resolveVerilogAModel({
    masterName,
    importedProject,
    doc,
    libraries:libraryManager.getLibraries(),
    activeLibraryId:activeLibrary?.library?.id||null,
  });
  verilogaJump=attachSchematicVerilogAJump({
    getDoc:()=>doc,
    getCurrent:()=>current,
    getSelected:()=>selected,
    getView:()=>view,
    isProbeActive:()=>mode!=='none',
    isEditActive:()=>Boolean(schematicEditor?.isToolActive?.()),
    resolveMaster:resolveVerilogAByMaster,
    openModel:(model,opts)=>verilogaPanel.openModel(model,opts),
  });
  schematicSidebar=mountSchematicSidebar({
    getProjectState:()=>({activeLibrary,importedProject,isReference:referenceActive()}),
    onOpenLibraryManager:()=>libraryManager.show(),
    isRemoteLibraryConnected:()=>Boolean(host.spiceowlConnector.getState().connected),
    onOpenCell:({library,cell})=>{
      if(library?.id&&cell?.id)void libraryManager.openProjectTop(library.id,cell.id);
    },
    onOpenVerilogA:(model,opts)=>verilogaPanel.openModel(model,opts),
    onOpenSchematic:()=>{ui.slots.schematic?.setVisible(true);},
    resolveVerilogA:resolveVerilogAByMaster,
  });
  function persistCanvas(target){
    const {disk,source}=target.bundle;
    const raw={...(source.rawSnapshot||source.snapshot)};
    const added={...source.addedFiles};
    disk.saving++;
    disk.queue=disk.queue.then(async()=>{
      if(disk.error)throw disk.error;
      const changes={},hashes={};
      for(const [path,record] of Object.entries({...added,...disk.manifest.files})){
        const text=raw['/'+path];
        if(typeof text!=='string')continue;
        hashes[path]=record.sha256;
        if(await sha256(text)!==record.sha256)changes[path]=text;
      }
      if(Object.keys(changes).length){
        const result=await libraryBridge.request('execute',{
          operation:'apply_changes',idempotency_key:crypto.randomUUID(),args:{...disk.ref,changes,hashes},
        });
        disk.manifest=result.manifest;
        disk.ref={...disk.ref,workspace_revision:result.workspace_revision,design_sha256:result.manifest.design_sha256};
      }
      if(activeLibrary?.bundle?.disk!==disk||disk.saving>1)return;
      activeLibrary.bundle.manifest=disk.manifest;
      schematicEditor.markSaved(raw);
      context={...context,file:{...context.file,dirty:false}};emit();
      syncActiveCircuitToSpiceOwl();
      void reportSchematicStatus();
    }).catch(error=>{
      if(!disk.error)ui.notify('本地修改已保留，写盘失败。请对比工作树后重新打开。'+error.message,{kind:'error'});
      disk.error=error;
    }).finally(()=>{disk.saving--;});
    return disk.queue;
  }

  async function refreshWorkingTree(info){
    const target=activeLibrary,disk=target?.bundle?.disk;
    if(!disk||switching)return;
    await disk.queue;
    if(target!==activeLibrary||disk.ref.workspace_revision===info?.workspace_revision)return;
    if(disk.error||schematicEditor?.isDirty()||document.querySelector('.cg-ed-source-dialog[open], [data-unsaved-source], textarea:focus,[contenteditable=true]:focus')){
      ui.notify('工作树已变化，保留本地编辑。请先对比磁盘版本。',{kind:'error'});
      return;
    }
    const bundle=await libraryManager.loadCell(target.library,target.cell,target.view);
    if(activeLibrary!==target||disk.saving||!bundle.disk)return;
    if(bundle.disk.ref.workspace_id!==disk.ref.workspace_id)throw Error('工作区已切换，请从库管理器重新打开。');
    if(bundle.disk.ref.design_sha256===disk.ref.design_sha256&&bundle.disk.ref.branch===disk.ref.branch){
      disk.ref=bundle.disk.ref;
      activeLibrary.base_commit=disk.ref.base_commit;
      context={...context,project:{...context.project,baseCommit:disk.ref.base_commit}};
      emit();syncActiveCircuitToSpiceOwl();
      return;
    }
    return openLibrary({...target,bundle,base_commit:bundle.base_commit},{skipConfirm:true});
  }
  window.addEventListener('spiceowl-workspace',e=>refreshWorkingTree(e.detail).catch(err=>ui.notify(err.message,{kind:'error'})));
  libraryBridge.subscribeMutation(({operation,result})=>{
    if(['commit','restore','restore_checkpoint','switch_branch','create_branch','rename_cell'].includes(operation))
      void refreshWorkingTree(result).catch(err=>ui.notify(err.message,{kind:'error'}));
  });
  schematicEditor=mountSchematicEditor({
    loadCell:(lib,cell,view)=>libraryManager.loadCell(lib,cell,view),
    listSymbolHosts:()=>remoteLibraryAdapter.listHosts(),
    onSyncSymbols:async(path,host_id,cds_lib)=>{
      const target=activeLibrary,disk=target?.bundle?.disk;
      if(!disk)throw Error('请从工作树打开电路。');
      await disk.queue;
      const file=path.replace(/^\//,'');
      const owner=target.bundle.owners?.[file];
      if(!owner)throw Error('当前文件没有独立 Cell 归属。');
      const root=file===disk.manifest.entry;
      const args=root?disk.ref:{library_id:owner[0],cell_id:owner[1],view_id:'schematic'};
      const design=await libraryBridge.request('read_design',args);
      if(activeLibrary!==target||disk.error||disk.saving||schematicEditor.isDirty()||
        design.manifest.entry!==file||design.workspace_id!==disk.ref.workspace_id||
        design.workspace_revision!==disk.ref.workspace_revision||
        design.manifest.files[file]?.sha256!==disk.manifest.files[file]?.sha256){
        throw Error('画布与工作树不一致，请先保存并刷新。');
      }
      const result=await libraryBridge.request('execute',{
        operation:'sync_pdk_symbols',idempotency_key:crypto.randomUUID(),
        args:{...disk.ref,...design.root,design_sha256:design.design_sha256,host_id,cds_lib},
      });
      if(result.status==='blocked')throw Error(Object.entries(result.errors).map(([k,v])=>k+' · '+v).join('，'));
      await refreshWorkingTree(result);
      ui.notify(result.status==='updated'?'已同步 '+result.models.length+' 种 OA 符号到 '+file:'当前文件的 OA 符号已是最新。');
    },
    openWorkingVersions:async()=>{
      await activeLibrary?.bundle?.disk?.queue;
      ui.slots.versions?.setVisible(true);
      await versionLoader?.ensure();
      await libraryVersions?.activate?.();
    },
    saveDesign:async()=>{
      const target=activeLibrary;
      const {manifest,source,branch,base_commit}=target.bundle;
      const raw=source.rawSnapshot||source.snapshot,changes={},hashes={};
      for(const [path,record] of Object.entries({...source.addedFiles,...manifest.files})){
        const body=raw['/'+path];
        if(typeof body!=='string')continue;
        hashes[path]=record.sha256;
        if(await sha256(body)!==record.sha256)changes[path]=body;
      }
      if(!Object.keys(changes).length)throw Error('当前没有需要写入的源文件。');
      if(activeLibrary!==target)throw Error('电路已更改，请重新保存。');
      const result=await libraryBridge.request('execute',{
        operation:'save_design',idempotency_key:'save-design-'+crypto.randomUUID(),
        args:{library_id:target.library.id,cell_id:target.cell.id,view_id:target.view.id,
          base_commit,branch,changes,hashes,design_sha256:manifest.design_sha256},
      });
      if(activeLibrary!==target)throw Error('保存期间画布已变化，请重新读取电路库。');
      target.bundle.manifest=result.manifest;
      target.bundle.owners=result.owners;
      source.addedFiles={};
      context={...context,file:{...context.file,dirty:false}};emit();
      ui.notify('已保存 '+result.files.length+' 个源文件到本地工作树。');
    },
    getProjectContext:()=>({activeLibrary,importedProject,isReference:referenceActive()}),
    getLibraries:()=>libraryManager?.getLibraries?.()||[],
    getVerilogAModels:()=>{
      if(importedProject?.rnlSnapshot)return indexSnapshotVerilogAFiles(importedProject.rnlSnapshot).list;
      const libs=libraryManager?.getLibraries?.()||[];
      const preferred=activeLibrary?.library?.id||null;
      return libs.length?indexLibraryVerilogAFiles(libs,preferred).list:[];
    },
    getPdkSession:()=>null,
    onOpenPdkSetup:()=>{showSpiceOwl({page:'hosts'});},
    isProbeActive:()=>mode!=='none',
    isVerilogAInstance:(objIndex,{doc:activeDoc,levelIndex})=>{
      const info=extractInstanceMaster(activeDoc,levelIndex,objIndex);
      return Boolean(info&&info.opens===null&&info.masterName&&resolveVerilogAByMaster(info.masterName));
    },
    bridge:null,
    onRequireConnector:feature=>workspaceHub?.requireConnector(feature),
    onFullBuild:()=>{void reportSchematicStatus();},
    onDocumentUpdated:({filePath,text,dirty,pending,source:nextSource})=>{
      if(filePath===PATH&&referenceActive()){
        source=text;
      }else if(activeLibrary?.bundle){
        activeLibrary={...activeLibrary,bundle:{...activeLibrary.bundle,source:nextSource,...(activeLibrary.bundle.source?.path===filePath?{text}:{})}};
      }else if(importedProject){
        const isRoot=context.file?.path===filePath;
        const supportFiles={...importedProject.supportFiles};
        if(!isRoot){
          const relative=filePath.replace(/^\//,'');
          const base=nextSource.path.slice(1,nextSource.path.lastIndexOf('/')+1);
          const key=Object.hasOwn(supportFiles,relative)?relative:relative.slice(base.length);
          supportFiles[key]=text;
        }
        importedProject={...importedProject,...(isRoot?{text}:{}),supportFiles,
          rnlSnapshot:nextSource?.rawSnapshot||nextSource?.snapshot||importedProject.rnlSnapshot};
        saveImportedSnapshot(importedProject);
        importedLayoutActions?.update();
      }
      const base=context.file?.designSha256;
      context={...context,file:{...context.file,designSha256:null,dirty:Boolean(schematicEditor?.isDirty?.()??dirty)}};emit();
      schematicOverlay.setDcAnnotation(null,{enabled:false});
      if(activeLibrary?.bundle?.disk)void persistCanvas(activeLibrary);
      else syncActiveCircuitToSpiceOwl(base,true);
      if(!pending)void reportSchematicStatus();
      schematicSidebar?.refresh();
    },
    notify:ui.notify,
  });
  let latestPluginCatalog=null;
  let pluginCatalogPublish=Promise.resolve();
  pluginHost=createPluginHost({
    editor:schematicEditor,
    getViewer:()=>({doc,current:{path:path.length?`/${path.join('/')}`:'/'},selected}),
    getProjectContext:()=>({activeLibrary,importedProject,isReference:referenceActive()}),
    notify:ui.notify,
    onCatalogChange:catalog=>publishPluginCatalog(catalog),
  });
  void publishPluginCatalog();
  register({id:'plugins.manage',menu:'plugins',label:'插件管理…',run:()=>pluginHost?.open()});
  register({id:'edit.undo',menu:'edit',label:'撤销',enabled:()=>Boolean(schematicEditor?.canUndo?.()),run:()=>schematicEditor?.undo()});
  register({id:'edit.redo',menu:'edit',label:'重做',enabled:()=>Boolean(schematicEditor?.canRedo?.()),run:()=>schematicEditor?.redo()});
  register({id:'edit.insert_instance',menu:'edit',label:'插入器件…',enabled:()=>Boolean(doc),run:()=>schematicEditor?.openInstancePicker()});
  register({id:'project.save_pr',menu:'project',label:'提交 Pull Request…',run:()=>schematicEditor?.openSavePr()});
  register({id:'help.schematic_shortcuts',menu:'help',label:'原理图快捷键…',run:()=>schematicEditor?.showShortcutsHelp()});
  let nextOpenSkipConfirm=false;
  host.openLibraryManager=()=>libraryManager.show();
  host.openProjectCanvas=async({libraryId,cellId,skipConfirm=false}={})=>{
    if(!libraryId)return false;
    if(libraryId==='basics'&&(cellId==='five-t-ota'||cellId==='rc-smoke')){
      if(cellId==='five-t-ota'){
        if(referenceActive())return true;
        return openReference({skipConfirm});
      }
    }
    if(activeLibrary?.library.id===libraryId&&(!cellId||activeLibrary.cell.id===cellId))return true;
    const prev=nextOpenSkipConfirm;
    nextOpenSkipConfirm=Boolean(skipConfirm);
    try{
      return await libraryManager.openProjectTop(libraryId,cellId||null);
    }finally{
      nextOpenSkipConfirm=prev;
    }
  };
  for(const id of ['studio-project','studio-entry']){const label=$(id)?.closest('label');if(label){label.classList.add('demo-library-trigger');label.title='点击打开电路库';label.addEventListener('click',()=>libraryManager.show());}}
  register({id:'project.library',menu:'project',label:'电路库…',run:()=>libraryManager.show()});
  function stopReference(){
    ++stageDcEpoch;stopStageDc?.();stopStageDc=null;
    onboardingWaves=false;
    setMode('none');referenceObserver?.disconnect();referenceObserver=null;agentStageMount=null;multiStripMount=null;waveformMount?.destroy();waveformMount=null;plotController=null;schematicOverlay.setAnnotations(null);schematicOverlay.setDcAnnotation(null);
    const root=ui.slots.waveforms.element;root.replaceChildren();root.classList.remove('wf-panel','wf-minimal');root.removeAttribute('title');root.setAttribute('aria-label','库视图的数据状态');
    const empty=document.createElement('section');empty.className='cg-library-empty-wave';
    const heading=document.createElement('strong'),note=document.createElement('p');heading.textContent='此视图尚未关联仿真波形';note.textContent='公开原理图与仿真运行分别管理；连接本机即可通过 ngspice 或 SpiceOwl 实跑仿真。';empty.append(heading,note);root.append(empty);
  }
  function libraryInformation(){
    renderSimulationPage();
  }
  let latestSchematicStatus=null;
  async function reportSchematicStatus({
    status=null,
    layoutMode=null,
    autoLayoutApplied=false,
    autoLayoutStats=null,
    autoLayoutError='',
    durationMs=0,
    actionRevision=0,
    failedError='',
    text=null,
    fileName='',
    projectName='',
    cellName='',
    origin='',
    sourceSha256=null,
  }={}){
    const activeCircuit=buildSpiceOwlCircuit();
    const curText=typeof text==='string'?text:(referenceActive()?source:(importedProject?.text||activeLibrary?.bundle?.text||''));
    const rawDiags=Array.isArray(doc?.diagnostics)?doc.diagnostics:[];
    const allDiagnostics=rawDiags.map(d=>({
      severity:d?.severity==='warning'?'warning':(d?.severity==='hint'||d?.severity==='info'?'info':'error'),
      message:String(d?.message||'').slice(0,500),
      ...(Number.isInteger(d?.line)&&d.line>=0?{line:d.line}:{}),
      ...(d?.file?{file:String(d.file).slice(0,180)}:{}),
    }));
    if(failedError&&!allDiagnostics.some(d=>d.severity==='error')){
      allDiagnostics.unshift({severity:'error',message:String(failedError).slice(0,500)});
    }
    const diagnostics=allDiagnostics.filter(d=>d.severity==='error')
      .concat(allDiagnostics.filter(d=>d.severity!=='error')).slice(0,24);
    const errorCount=allDiagnostics.filter(d=>d.severity==='error').length;
    const warningCount=allDiagnostics.filter(d=>d.severity==='warning').length;
    const rawStats=doc&&!doc.failed?summarizeSolvedDocument(doc):autoLayoutStats;
    const stats={
      levels:Number(rawStats?.levels)||0,
      instances:Number(rawStats?.instances)||0,
      placed_instances:Number(rawStats?.placedInstances??rawStats?.placed_instances)||0,
      unplaced_instances:Number(rawStats?.unplacedInstances??rawStats?.unplaced_instances)||0,
      empty_levels:Number(rawStats?.emptyLevels??rawStats?.empty_levels)||0,
      unrouted:Math.max(Number(rawStats?.unrouted)||0,Number(autoLayoutStats?.unrouted)||0),
      wire_segments:Number(rawStats?.wireSegments)||0,
      duration_ms:Number(durationMs)||0,
    };
    const effStatus=status||(failedError||doc?.failed||errorCount>0?'error':'ready');
    const effMode=layoutMode||(importedProject?(importedProject.fromSchematic&&importedProject.rnlApplied?'virtuoso':(importedProject.autoLayoutApplied?'autolayout':'authored')):(activeLibrary?'library':'reference'));
    const variables=curText?parseDesignVariables(curText):[];
    stats.design_variable_count=variables.length;
    const designVariables=variables.slice(0,32).map(v=>({name:v.name,value:v.value}));
    const entry=activeCircuit?.entryPayload;
    const boundText=entry?.netlist_text||curText;
    const boundFile=context.file;
    const sha=boundText?await sha256(boundText).catch(()=>null):sourceSha256;
    const design=boundText?await designHash(boundText,entry?.support_files):null;
    if(boundFile!==context.file)return null;
    if(design&&boundFile){
      context={...context,file:{...boundFile,currentTextSha256:sha,designSha256:design}};emit();
    }
    const report={
      schema:'chipdock.schematic-status.v1',
      status:effStatus,
      revision:Number.isInteger(Number(actionRevision))&&Number(actionRevision)>0?Number(actionRevision):0,
      file_name:fileName||activeCircuit?.entryPayload?.file_name||'',
      project_name:projectName||activeCircuit?.entryPayload?.project_name||'',
      cell_name:cellName||activeCircuit?.entryPayload?.cell_name||'',
      origin:origin||(importedProject?(importedProject.origin||'local'):(activeLibrary?'library':'reference')),
      ...(sha?{source_sha256:sha,design_sha256:design}:{}),
      layout_mode:effMode,
      auto_layout_applied:Boolean(autoLayoutApplied),
      auto_layout_error:String(autoLayoutError||'').slice(0,1000),
      stats,
      diagnostics,
      error_count:errorCount,
      warning_count:warningCount,
      design_variables:designVariables,
      ...(typeof ui.getPanelState==='function'?{panels:ui.getPanelState()}:{}),
    };
    latestSchematicStatus=report;
    if(host.spiceowl?.isConnected?.()){
      void host.spiceowl.reportSchematicStatus?.(report)?.catch(()=>{});
    }
    return report;
  }
  async function publishPluginCatalog(catalog=null){
    if(!pluginHost)return null;
    try{
      const next=catalog||await pluginHost.getAgentCatalog();
      latestPluginCatalog=next;
      if(host.spiceowl?.isConnected?.()){
        const send=()=>host.spiceowl.reportPluginCatalog?.(next);
        pluginCatalogPublish=pluginCatalogPublish.then(send,send).catch(()=>{});
        await pluginCatalogPublish;
      }
      return next;
    }catch{
      return null;
    }
  }
  async function reportPluginResult(payload={}){
    const result={schema:'chipdock.plugin-result.v1',...payload};
    if(host.spiceowl?.isConnected?.()){
      try{
        await host.spiceowl.reportPluginResult?.(result);
      }catch{}
    }
    return result;
  }
  let syncQueue=Promise.resolve(),lastSent=null;
  function syncActiveCircuitToSpiceOwl(baseDesign=null,editing=false){
    if(!host.spiceowl?.isConnected?.())return;
    const activeCircuit=buildSpiceOwlCircuit();
    if(activeCircuit?.entryPayload){
      const payload=activeCircuit.entryPayload;
      const previous=lastSent;
      lastSent=payload;
      syncQueue=syncQueue.then(async()=>{
        if(editing&&!baseDesign&&previous)baseDesign=await designHash(previous.netlist_text,previous.support_files);
        if(baseDesign)payload.base_design_sha256=baseDesign;
        return host.spiceowl.syncCircuit(payload);
      }).catch(err=>{
        ui.notify('电路同步失败，已保留本地修改。'+err.message,{kind:'error'});
      });
    }
  }
  async function importNetlistProject(payload,opts={}){
    const skipConfirm=Boolean(opts?.skipConfirm);
    const fromAgent=Boolean(opts?.fromAgent);
    const actionRevision=Number.isInteger(Number(opts?.actionRevision))&&Number(opts.actionRevision)>0?Number(opts.actionRevision):0;
    if(switching)return false;
    if(!skipConfirm&&!await confirmLeave('导入你的电路项目'))return false;
    const rnlSource=buildImportedRnlSource(payload);
    ++onboardingWaveEpoch;switching=true;activeLibrary=null;
    stopReference();
    const supportFiles=payload.supportFiles||{};
    const supportCount=Object.keys(supportFiles).length;
    const displayLabel=payload.origin==='ssh'
      ? `SSH · ${payload.sshTarget} / ${payload.fileName}`
      : `本地 · ${payload.projectName||payload.fileName}`;
    const projectBadge=payload.origin==='ssh'?`SSH · ${payload.sshTarget}`:`本地 · ${payload.projectName||payload.fileName}`;
    if(isVerilogAFile(payload.fileName)){
      try{
        importedProject={
          origin:payload.origin||'local',
          name:payload.projectName||payload.fileName,
          fileName:payload.fileName,
          label:displayLabel,
          sshTarget:payload.sshTarget||null,
          remotePath:payload.remotePath||null,
          supportCount,
          supportFiles,
          rnlSnapshot:rnlSource.rawSnapshot||rnlSource.snapshot,
          text:payload.text,
        };
        syncAvailableVerilogA();
        await verilogaPanel.openModel({
          path:payload.remotePath||payload.entryPath||payload.fileName,
          text:payload.text,
          origin:payload.origin==='ssh'?`SSH · ${payload.sshTarget||''}`:'本地导入',
        },{reveal:true});
        ui.notify(`已在 Verilog-A 代码面板打开「${payload.fileName}」。`);
        return true;
      }finally{
        switching=false;
      }
    }
    $('studio-project').replaceChildren(new Option(projectBadge,'imported-netlist'));
    $('studio-entry').replaceChildren(new Option(payload.fileName,rnlSource.path));
    $('studio-run').replaceChildren(new Option('未关联仿真运行',''));
    context={project:{id:'imported-netlist',name:payload.projectName||payload.fileName,sourceCommit:null},run:null,selection:null,loading:true,loadState:'loading',
      file:{path:rnlSource.path,currentTextSha256:null,dirty:false},geometry:{bundleCommit:null,manifestSha256:null,sourceMatch:null,state:'snapshot'}};emit();
    ui.setNativeState({loading:true,hidden:false});$('studio-native-note').textContent='正在加载导入的网表…';
    try{
      const opened=await openSource(rnlSource,false,undefined,false,null,null,true);
      if(!opened||!doc||doc.failed)throw Error('导入的网表未能完成 RNL 解析；请检查 Problems 诊断。');

      // Automatically solve & draw plain netlists via official RNL 0.6.7 WASM Solver.
      // Virtuoso OA exports with `rnlApplied === true` ALWAYS keep exact OA coordinates verbatim.
      const resolved=await resolveImportedSchematic({
        payload,
        doc,
        rnlSource,
        openRnlSource:async nextSrc=>{
          const ok=await openSource(nextSrc,false,undefined,false,null,null,true);
          if(!ok||!doc||doc.failed)throw Error('RNL Solver 输出未能完成解析');
        },
        setStatus:msg=>{$('studio-native-note').textContent=msg;},
        notify:ui.notify,
      });
      const activeText=resolved.text??payload.text;
      const activeSupport=resolved.supportFiles||supportFiles;
      const activeSource=resolved.rnlSource||rnlSource;
      const errors=doc.diagnostics.filter(d=>d.severity==='error');
      const textHash=await sha256(activeText);
      importedProject={
        origin:payload.origin||'local',
        name:payload.projectName||payload.fileName,
        libName:payload.libName||'',
        cellName:payload.cellName||'',
        fileName:payload.fileName,
        label:displayLabel,
        sshTarget:payload.sshTarget||null,
        remotePath:payload.remotePath||null,
        clean:Boolean(payload.clean||opts?.clean),
        fromSchematic:Boolean(payload.fromSchematic),
        maestroApplied:Boolean(payload.maestroApplied),
        rnlApplied:Boolean(payload.rnlApplied),
        rnlStats:payload.rnlStats||null,
        autoLayoutApplied:Boolean(resolved.autoLayoutApplied),
        autoLayoutStats:resolved.autoLayoutStats||null,
        autoLayoutMode:resolved.layout||'lines',
        autoLayoutError:resolved.error||'',
        warnings:Array.isArray(payload.warnings)?payload.warnings:[],
        supportCount:Object.keys(activeSupport).length,
        supportFiles:activeSupport,
        entryPath:activeSource.path,
        rnlSnapshot:activeSource.rawSnapshot||activeSource.snapshot,
        text:activeText,
      };
      saveImportedSnapshot(importedProject);
      liveSync.setProjectScope(resolveScopeForDescriptor({
        origin:importedProject.origin,
        libName:importedProject.libName,
        projectName:importedProject.name,
        cellName:importedProject.cellName,
        fileName:importedProject.fileName,
        remotePath:importedProject.remotePath,
        clean:Boolean(importedProject.clean),
      }));
      syncAvailableVerilogA();
      verilogaJump?.clear();
      schematicSidebar?.refresh();
      schematicEditor?.resetBaselines();
      importedLayoutActions?.update();
      context={...context,loading:false,loadState:errors.length?'error':'ready',file:{...context.file,currentTextSha256:textHash}};emit();
      const schWasHidden=!ui.slots.schematic?.isVisible?.();
      ui.slots.schematic?.setVisible(true);
      fit();
      if(schWasHidden)requestAnimationFrame(()=>{try{fit();}catch{}});
      const depNote=importedProject.supportCount?`（含 ${importedProject.supportCount} 个依赖文件）`:'';
      const rnlNote=payload.rnlApplied&&payload.rnlStats
        ? ` · 已保留 Virtuoso 原图坐标（${payload.rnlStats.cells||1} 级 / ${payload.rnlStats.placed||0} 器件 / ${payload.rnlStats.wires||0} 连线，免 Agent）`
        : resolved.autoLayoutApplied&&resolved.autoLayoutStats
          ? ` · RNL Solver 已自动绘图（${resolved.autoLayoutStats.placedInstances}/${resolved.autoLayoutStats.instances} 器件，${resolved.durationMs}ms）`
          : resolved.error
            ? ` · 自动布局未完成（可点击「✨ Agent 优化绘图」）`
            : '';
      $('studio-native-note').textContent=`${displayLabel}${depNote}${rnlNote} · ${errors.length?errors.length+' 项 RNL 诊断':'可直接编辑、保存坐标或运行仿真'}`;
      renderSimulationPage();
      const draftNote=resolved.mode==='draft'?'（迭代稿，交付前请补齐布局和走线）':'';
      ui.notify(`已在画布打开「${payload.fileName}」${depNote}${rnlNote}${draftNote}${host.spiceowlConnector.getState().connected?'，并已同步至 SpiceOwl 仿真与 AI':''}。`);
      if(resolved.error)ui.notify(`RNL Solver 未完成自动布局（${resolved.error}），可点击画布上方「✨ Agent 优化绘图」让 Agent 协助绘制。`,{kind:'warning'});
      if(errors.length)ui.notify('原理图存在 '+errors.length+' 项 RNL 诊断；请查看左侧「问题」。',{kind:'warning'});
      void reportSchematicStatus({
        status:errors.length||resolved.error?'error':'ready',
        layoutMode:resolved.mode||'authored',
        autoLayoutApplied:Boolean(resolved.autoLayoutApplied),
        autoLayoutStats:resolved.autoLayoutStats||null,
        autoLayoutError:resolved.error||'',
        durationMs:resolved.durationMs||0,
        actionRevision,
        text:activeText,
        fileName:payload.fileName,
        projectName:payload.projectName||payload.fileName,
        cellName:payload.cellName||'',
        origin:payload.origin||'local',
        sourceSha256:textHash,
      });
      if(!fromAgent||resolved.autoLayoutApplied)syncActiveCircuitToSpiceOwl();
      else lastSent=buildSpiceOwlCircuit()?.entryPayload;
      return true;
    }catch(error){
      context={...context,loading:false,loadState:'error'};emit();
      $('studio-native-note').textContent='导入网表加载失败 · '+payload.fileName;
      void reportSchematicStatus({
        status:'error',
        layoutMode:'autolayout_failed',
        autoLayoutError:error?.message||String(error),
        failedError:error?.message||String(error),
        actionRevision,
        text:payload.text,
        fileName:payload.fileName,
        projectName:payload.projectName||payload.fileName,
        cellName:payload.cellName||'',
        origin:payload.origin||'local',
      });
      throw error;
    }finally{
      switching=false;ui.setNativeState({loading:false,hidden:false});
    }
  }
  async function openLibrary(value,opts={}){
    const skipConfirm=Boolean(opts?.skipConfirm??nextOpenSkipConfirm);
    if(switching)return false;
    if(!skipConfirm&&!await confirmLeave('打开公开库视图'))return false;
    const canonicalView=value.view?.backingViewId?(value.cell.views.find(v=>v.id===value.view.backingViewId)||value.view):value.view;
    ++onboardingWaveEpoch;switching=true;activeLibrary={...value,view:canonicalView};importedProject=null;versionSelection={...value,view:canonicalView};stopReference();libraryInformation(value);
    const viewLabel=formatViewLabel(value.view),libLabel=formatLibraryName(value.library);
    $('studio-project').replaceChildren(new Option(libLabel,value.library.id));$('studio-entry').replaceChildren(new Option(value.cell.name+' / '+viewLabel,value.view.entry));$('studio-run').replaceChildren(new Option('未关联仿真运行',''));
    context={project:{id:(value.origin==='working'?'local-library:':'public-library:')+value.library.id+':'+value.cell.id,sourceCommit:null,baseCommit:value.origin==='working'?value.bundle.base_commit:null,libraryId:value.library.id,cellId:value.cell.id},run:null,selection:null,loading:true,loadState:'loading',file:{path:value.bundle.source.path,currentTextSha256:null,dirty:false},geometry:{bundleCommit:null,manifestSha256:null,sourceMatch:null,state:'snapshot'}};emit();
    ui.setNativeState({loading:true,hidden:false});$('studio-native-note').textContent='读取公开库视图…';
    try{
      const liveSource={...value.bundle.source,readonly:false};
      const opened=await openSource(liveSource,false,undefined,false,null,null,true);
      if(!opened||!doc||doc.path!==value.bundle.source.path||doc.failed)throw Error('库视图未能完成加载；请查看 RNL 诊断。');
      if(value.view.level!==undefined&&doc.levels?.length){const level=value.view.level==='@top'?0:doc.levels.findIndex(l=>l.title===value.view.level);if(level<0)throw Error('清单指定的原生层级不存在：'+value.view.level);await enterRoot(level,{here:true,newWindow:false});}
      const errors=doc.diagnostics.filter(d=>d.severity==='error');
      context={...context,loading:false,loadState:errors.length?'error':'ready',file:{...context.file,currentTextSha256:await sha256(value.bundle.text)}};emit();
      liveSync.setProjectScope(resolveScopeForDescriptor({
        libraryId:value.library.id,
        libraryName:formatLibraryName(value.library),
        cellId:value.cell.id,
        cellName:value.cell.name||value.cell.id,
      }));
      fit();ui.slots.schematic?.setVisible(true);
      if(value.view?.virtualSymbol){setSidebar(true);setPane('symbol');}
      else if(!doc.levels?.length&&value.view?.entry?.endsWith('.rnl')){setSidebar(true);setPane('netlist');}
      syncAvailableVerilogA();verilogaJump?.clear();schematicSidebar?.refresh();schematicEditor?.resetBaselines();importedLayoutActions?.update();
      if(!libraryManager.getLibraries().length)void libraryManager.ensureLoaded().then(syncAvailableVerilogA).catch(()=>{});
      $('studio-native-note').textContent=[formatLibraryName(value.library),value.cell.name,viewLabel].join(' / ')+(value.origin==='working'?' · 本机快照 · ':' · 公开文件 · ')+(errors.length?errors.length+' 项 RNL 诊断':'未关联仿真');
      if(errors.length)ui.notify('原理图已打开，存在 '+errors.length+' 项 RNL 诊断；请查看 Problems。',{kind:'warning'});
      syncActiveCircuitToSpiceOwl();
      void reportSchematicStatus({layoutMode:'library'});
      return true;
    }catch(error){context={...context,loading:false,loadState:'error'};emit();$('studio-native-note').textContent='库视图加载失败 · '+value.cell.name+' · 未关联仿真';throw error;}
    finally{switching=false;ui.setNativeState({loading:false,hidden:false});}
  }
  async function openReference(opts={}){
    const skipConfirm=Boolean(opts?.skipConfirm);
    if(switching)return false;
    if(!skipConfirm&&!await confirmLeave('返回 5T-OTA 示例电路'))return false;
    ++onboardingWaveEpoch;switching=true;stopReference();context={...context,run:null,selection:null,loading:true};emit();ui.setNativeState({loading:true,hidden:false});
    try{
      const opened=await openSource(referenceSource(source),false,undefined,false,null,null,true);
      if(!opened||!doc||doc.failed||doc.diagnostics.some(d=>d.severity==='error'))throw Error('5T-OTA schematic failed to compile');
      activeLibrary=null;importedProject=null;context={project:{id:'five-t-ota',sourceCommit:null},run:{runId:RUN},selection:null,loading:false,loadState:'ready',file:{path:PATH,currentTextSha256:hash,dirty:false},geometry:{bundleCommit:null,manifestSha256:hash,sourceMatch:true,state:'ready'}};
      $('studio-project').replaceChildren(new Option('5T-OTA · 五管跨导运放','five-t-ota'));$('studio-entry').replaceChildren(new Option('RNL 原理图 (0.18µm BSIM3)','five-t-ota'));$('studio-run').replaceChildren(new Option('ngspice-47 · v2 优化版',RUN));
      liveSync.setProjectScope(INITIAL_REF_SCOPE);
      $('studio-native-note').textContent='5T-OTA 五管跨导运放 · 对称 RNL 原理图 · ngspice-47 实跑验证 (AC/TRAN/DC/Noise)';switching=false;renderSimulationPage();emit();if(ui.slots.waveforms.isVisible())await mountReferenceWaves();fit();ui.slots.schematic?.setVisible(true);if(opts?.viewId==='symbol'){setSidebar(true);setPane('symbol');}syncAvailableVerilogA();verilogaJump?.clear();schematicSidebar?.refresh();schematicEditor?.resetBaselines();importedLayoutActions?.update();syncActiveCircuitToSpiceOwl();void reportSchematicStatus({layoutMode:'reference',actionRevision:Number(opts?.actionRevision)||0});return true;
    }catch(error){context={...context,run:null,selection:null,loading:false,loadState:'error'};emit();$('studio-native-note').textContent='5T-OTA 示例加载失败';throw error;}
    finally{switching=false;ui.setNativeState({loading:false,hidden:false});}
  }
  function libraryVersionSelection(){
    if(!versionSelection)return null;
    const {library,cell,view}=versionSelection;
    const matches=!context.loading&&activeLibrary?.library.id===library.id&&activeLibrary?.cell.id===cell.id&&activeLibrary?.view.id===view.id;
    return {library_id:library.id,cell_id:cell.id,library:library.name,cell:cell.name,view_id:view.id,view:view.label,directory:cell.directory,entry:view.entry,
      files:[...new Set(cell.views.flatMap(item=>item.files))],has_schematic:cell.views.some(item=>item.kind==='rnl'),source_sha256:matches?context.file.currentTextSha256:null};
  }
  async function ensureVersionSelection(){
    if(versionSelection)return;
    const catalog=await createLibraryClient().load();if(versionSelection)return;
    const library=catalog.libraries.find(item=>item.id==='basics'),cell=library?.cells.find(item=>item.id==='five-t-ota')||library?.cells.find(item=>item.id==='rc-smoke'),view=cell?.views.find(item=>item.id==='netlist');
    if(library&&cell&&view){versionSelection={library,cell,view};emit();}
  }
  window.addEventListener('viewer-navigate',()=>{
    if(switching||!doc||doc.path===PATH)return;
    if(activeLibrary&&doc.path===activeLibrary.bundle?.source?.path)return;
    if(importedProject&&doc.path===context.file?.path)return;
    const openedDoc=doc,snapshot=host.getOnboardingSource();activeLibrary=null;importedProject=null;
    ++onboardingWaveEpoch;stopReference();importedLayoutActions?.update();syncAvailableVerilogA();renderCircuitSummary();schematicSidebar?.refresh();
    context={project:{id:'imported-netlist',sourceCommit:null},run:null,selection:null,loading:false,loadState:'ready',
      file:{path:openedDoc.path,currentTextSha256:null,dirty:false},geometry:{bundleCommit:null,manifestSha256:null,sourceMatch:null,state:'snapshot'}};
    liveSync.setProjectScope(resolveScopeForDescriptor({
      origin:'local',
      projectName:openedDoc.name||openedDoc.path,
      fileName:openedDoc.name||openedDoc.path,
    }));
    $('studio-project').replaceChildren(new Option('已导入网表','imported-netlist'));$('studio-entry').replaceChildren(new Option(openedDoc.name||openedDoc.path,openedDoc.path));$('studio-run').replaceChildren(new Option('未关联仿真运行',''));
    $('studio-native-note').textContent='已导入网表 · 在右侧仿真面板配置服务器与运行';emit();showEnvironment();
    if(snapshot)void sha256(snapshot.text).then(hash=>{if(doc===openedDoc&&context.file?.path===openedDoc.path){context={...context,file:{...context.file,currentTextSha256:hash}};emit();}});
  });
  const showSlotRetryError=(slot,label,retryFn,error)=>{
    panelError(error);
    const box=document.createElement('p');box.className='workbench-panel-error';box.setAttribute('role','alert');
    box.textContent=`${label}加载失败：${error?.message||error}`;
    const btn=document.createElement('button');btn.type='button';btn.textContent='重试';
    btn.onclick=()=>{box.textContent=`正在重新加载${label}…`;void retryFn().catch(()=>{});};
    box.append(document.createElement('br'),btn);
    slot.element.replaceChildren(box);
  };
  aiLoader=whenVisible(ui.slots.ai,async()=>{
    const {mountAiSlot}=await importWithRetry(()=>import('../remote/ai-slot.js'),new URL('../remote/ai-slot.js',import.meta.url));
    aiSlot=mountAiSlot(host);
    workspaceHub?.update();
    return aiSlot;
  },{onError:error=>showSlotRetryError(ui.slots.ai,'AI 面板',()=>aiLoader.retry(),error)});
  host.requestAgentAssistance=async request=>{
    ui.slots.ai.setVisible(true);
    const slotHandle=await aiLoader.ensure();
    const res=slotHandle?.queueDraft?.(request)||{status:'queued',message:'已打开 AI 面板。'};
    if(res.message)ui.notify(res.message,{kind:'info'});
    return res;
  };
  host.getSpiceOwlCircuit=buildSpiceOwlCircuit;
  host.getWorkbenchContext=()=>{
    const activeCircuit=buildSpiceOwlCircuit();
    const curText=referenceActive()?source:(importedProject?.text||activeLibrary?.bundle?.text||'');
    const designVariables=curText?parseDesignVariables(curText).map(v=>({name:v.name,value:v.value})):[];
    return {
      active:{
        label:activeCircuit?.label||'',
        meta:activeCircuit?.meta||'',
        fileName:activeCircuit?.entryPayload?.file_name||'',
        origin:importedProject?(importedProject.origin||'local'):(activeLibrary?'library':'reference'),
      },
      designVariables,
      schematicStatus:latestSchematicStatus,
      plugins:latestPluginCatalog
        ? latestPluginCatalog.plugins.map(plugin=>({
          id:plugin.id,
          name:plugin.name,
          version:plugin.version,
          actions:plugin.actions.map(action=>({
            id:action.id,
            title:action.title,
            target:action.target,
          })),
        }))
        : [],
      panels:typeof ui.getPanelState==='function'?ui.getPanelState():null,
      builtinProjects:[
        {project:'5t-ota',libraryId:'basics',cellId:'five-t-ota',label:'5T-OTA · 五管跨导运放'},
        {project:'1g-adc',libraryId:'pipetisar-real',cellId:'TB_PIPE_RS9_N06',label:'1G 12-bit Pipeline-SAR ADC'},
      ],
    };
  };
  const readHubStatus=()=>{
    const so=host.spiceowlConnector.getState();
    const detail=so.connected
      ? `已复用 SpiceOwl Connector：${so.baseUrl}${so.version?` (v${so.version})`:''}`
      : '';
    return {
      ai:Boolean(so.connected),
      simulation:Boolean(so.connected),
      library:false,
      connecting:Boolean(so.connecting),
      hasLegacyNode:false,
      detail,
    };
  };
  const subscribeHub=fn=>{const off0=host.spiceowlConnector.subscribe(fn),off1=contextAdapter.subscribe(fn);return()=>{off0?.();off1?.();};};
  const onSpiceOwlPaired=client=>{
    $('studio-identity').textContent='本机已连接';
    ui.notify(`已复用本机 SpiceOwl Connector（${client.baseUrl}），仿真、SSH 导入与 AI Agent 已就绪。`);
    const activeCircuit=buildSpiceOwlCircuit();
    if(activeCircuit?.entryPayload){
      void host.spiceowl.syncCircuit(activeCircuit.entryPayload).catch(()=>{});
    }
    void reportSchematicStatus();
    void publishPluginCatalog();
    void aiLoader.ensure().catch(()=>{});
    workspaceHub?.update();
  };
  const connectDirect=async(opts={})=>{
    const soState=host.spiceowlConnector.getState();
    if(soState.connected){
      workspaceHub?.open();
      return host.spiceowlConnector.getClient();
    }
    const knownBase=opts?.baseUrl||(soState.ready?soState.baseUrl:'');
    if(knownBase){
      try{
        const client=await host.spiceowlConnector.connect({baseUrl:knownBase});
        onSpiceOwlPaired(client);
        return client;
      }catch(e){
        const msg=String(e?.message||e||'');
        if(/阻止|超时|取消/.test(msg))ui.notify(msg,{kind:'warning'});
        else{ui.notify(msg,{kind:'error'});workspaceHub?.open({feature:'复用本机 SpiceOwl Connector'});}
        return null;
      }
    }
    const found=await host.spiceowlConnector.probe();
    if(!found?.ready){
      workspaceHub?.open({feature:'复用本机 SpiceOwl Connector（SSH 仿真 / Virtuoso 导入 / AI）'});
      return null;
    }
    try{
      const client=await host.spiceowlConnector.connect({baseUrl:found.baseUrl});
      onSpiceOwlPaired(client);
      return client;
    }catch(e){
      const msg=String(e?.message||e||'');
      if(/阻止/.test(msg))workspaceHub?.open({feature:'点击「立即授权并连接」完成 SpiceOwl Connector 授权'});
      ui.notify(msg,{kind:'warning'});
      return null;
    }
  };
  host.onConnectSpiceOwl=connectDirect;
  host.openAgentConnections=()=>{
    if(host.spiceowlConnector.getState().connected){
      ui.slots.ai.setVisible(true);
      void aiLoader.ensure();
      return;
    }
    workspaceHub?.requireConnector('配置本机 AI Agent（Codex / Claude / Gemini / OpenCode）与 MCP');
  };
  workspaceHub=mountWorkspaceHub({
    toolbar:$('studio-toolbar'),
    mode:'demo',
    spiceowlConnector:host.spiceowlConnector,
    getStatus:readHubStatus,
    subscribe:subscribeHub,
    onConnect:connectDirect,
    onDisconnect:()=>{host.spiceowlConnector.disconnect();$('studio-identity').textContent='网页模式';},
    onOpenConnections:host.openAgentConnections,
    onOpenAI:()=>{ui.slots.ai.setVisible(true);void aiLoader.ensure();},
    onOpenSimulation:()=>{showSpiceOwl();},
  });
  importedLayoutActions=mountImportedLayoutActions({
    getImported:()=>importedProject,
    getCurrentText:()=>importedProject?.text||host.getOnboardingSource()?.text||'',
    libraryBridge,
    getLibraries:()=>libraryManager?.getLibraries?.()||[],
    notify:ui.notify,
    onRelayout:async({layout})=>{
      if(!importedProject)return;
      const curText=importedProject.text||host.getOnboardingSource()?.text||'';
      $('studio-native-note').textContent=`正在使用 RNL Solver (${layout}) 重新自动布局与布线…`;
      const solved=await autoLayoutNetlist({
        entryPath:importedProject.entryPath?.replace(/^\//,'')||importedProject.fileName,
        fileName:importedProject.fileName,
        text:curText,
        supportFiles:importedProject.supportFiles||{},
        rnlSnapshot:importedProject.rnlSnapshot||null,
        dialect:detectNetlistDialect(importedProject.fileName,curText),
        layout,
        seconds:6,
        timeall:10,
      });
      if(!solved.ok)throw Error(solved.error||'RNL Solver 未能完成自动布局');
      const nextSrc=buildImportedRnlSource({
        entryPath:importedProject.entryPath?.replace(/^\//,'')||importedProject.fileName,
        fileName:importedProject.fileName,
        text:solved.text,
        supportFiles:importedProject.supportFiles||{},
        rnlSnapshot:solved.rnlSnapshot,
      });
      const opened=await openSource(nextSrc,false,undefined,false,null,null,true);
      if(!opened||!doc||doc.failed)throw Error('自动布局后的 RNL 未能通过渲染解析');
      importedProject={
        ...importedProject,
        text:solved.text,
        rnlSnapshot:nextSrc.rawSnapshot||nextSrc.snapshot,
        rnlApplied:false,
        autoLayoutApplied:true,
        autoLayoutStats:solved.stats,
        autoLayoutMode:layout,
        autoLayoutError:'',
      };
      saveImportedSnapshot(importedProject);
      schematicEditor?.resetBaselines();
      schematicSidebar?.refresh();
      importedLayoutActions?.update();
      fit();
      $('studio-native-note').textContent=`${importedProject.label} · RNL Solver (${layout}) 已自动绘图（${solved.stats.placedInstances}/${solved.stats.instances} 器件，${solved.durationMs}ms）`;
      ui.notify(`RNL Solver (${layout}) 已完成自动布局与布线（${solved.stats.placedInstances}/${solved.stats.instances} 器件，${solved.durationMs}ms）。`);
      syncActiveCircuitToSpiceOwl();
      void reportSchematicStatus({layoutMode:'autolayout',autoLayoutApplied:true,autoLayoutStats:solved.stats,durationMs:solved.durationMs,text:solved.text});
    },
    onAskAgent:async({prompt,imported})=>{
      if(!host.spiceowlConnector.getState().connected){
        workspaceHub?.requireConnector('调用本机 AI Agent 优化当前原理图 RNL 布局');
        return;
      }
      await host.requestAgentAssistance({
        kind:'schematic_layout',
        prompt,
        context:{
          action:'schematic_layout',
          title:`优化原理图布局：${imported.fileName}`,
          file_name:imported.fileName,
          origin:imported.origin,
          auto_layout_stats:imported.autoLayoutStats||null,
        },
      });
    },
    onSavedToLibrary:async({libraryId,cellId})=>{
      await libraryManager?.ensureLoaded?.({force:true}).catch(()=>{});
      if(libraryManager?.openProjectTop)await libraryManager.openProjectTop(libraryId,cellId);
    },
  });
  projectImporter=createProjectImporter({
    doc:document,
    onImport:importNetlistProject,
    onOpenRemoteLibrary:()=>libraryManager.openRemote(),
    getSavedSnapshot:loadImportedSnapshot,
    notify:ui.notify,
  });
  host.openProjectImport=(tab='local')=>projectImporter.open(tab);
  host.requireLocalConnector=feature=>workspaceHub?.requireConnector(feature);
  versionLoader=whenVisible(ui.slots.versions,async()=>{
    const {mountLibraryVersions}=await importWithRetry(()=>import('../library/versions.js'),new URL('../library/versions.js',import.meta.url));
    libraryVersions=mountLibraryVersions({
      element:ui.slots.versions.element,
      getActiveCircuit:buildSpiceOwlCircuit,
      getLiveSourceText:()=>host.getOnboardingSource?.()?.text??(referenceActive()?source:(importedProject?.text||activeLibrary?.bundle?.text||'')),
      applyRolledBackText:(restored,opts)=>applyVersionTextToCanvas(restored,opts),
      spiceowlAdapter:host.spiceowl,
      spiceowlConnector:host.spiceowlConnector,
      liveSync,
      localVcsStore,
      getSelection:libraryVersionSelection,
      subscribeSelection:fn=>contextAdapter.subscribe(fn),
      bridge:libraryBridge,
      notify:ui.notify,
      onBrowse:()=>libraryManager.show(),
      deferLoad:true,
      onActivate:ensureVersionSelection,
    });
    return libraryVersions;
  },{onError:error=>showSlotRetryError(ui.slots.versions,'版本面板',()=>versionLoader.retry(),error)});
  setPane('files');setBackground('light',{persist:false});
  await openSource(referenceSource(source),false);
  if(!doc||doc.failed||doc.diagnostics.some(d=>d.severity==='error'))throw Error('5T-OTA schematic failed to compile');
  fit();schematicSidebar?.refresh();schematicEditor?.resetBaselines();ui.setNativeState({loading:false,hidden:false});$('studio-native-note').textContent='5T-OTA 五管跨导运放 · 对称 RNL 原理图 · ngspice-47 实跑验证 (AC/TRAN/DC/Noise)';
  {
    const canvasEl=document.getElementById('canvas');
    let lastFitW=canvasEl?.clientWidth||0;
    let lastFitH=canvasEl?.clientHeight||0;
    let userAdjustedView=false;
    let schematicNeedsFit=!(lastFitW>60&&lastFitH>60);
    let fitRaf=0;
    let dragStart=null;
    const scheduleAutoFit=(force=false)=>{
      if(!canvasEl)return;
      const w=canvasEl.clientWidth,h=canvasEl.clientHeight;
      if(w<=60||h<=60){schematicNeedsFit=true;return;}
      if(!force&&userAdjustedView&&!schematicNeedsFit)return;
      if(fitRaf)cancelAnimationFrame(fitRaf);
      fitRaf=requestAnimationFrame(()=>{
        fitRaf=0;
        const cw=canvasEl.clientWidth,ch=canvasEl.clientHeight;
        if(cw<=60||ch<=60)return;
        schematicNeedsFit=false;
        lastFitW=cw;lastFitH=ch;
        try{fit();}catch{}
      });
    };
    const markManualZoom=()=>{userAdjustedView=true;};
    canvasEl?.addEventListener('wheel',markManualZoom,{passive:true});
    canvasEl?.addEventListener('pointerdown',e=>{
      if(e.button!==0&&e.button!==1)return;
      if(canvasEl.classList.contains('comment-tool'))return;
      dragStart={x:e.clientX,y:e.clientY};
    },{passive:true});
    canvasEl?.addEventListener('pointermove',e=>{
      if(!dragStart)return;
      if(Math.hypot(e.clientX-dragStart.x,e.clientY-dragStart.y)>8){
        userAdjustedView=true;
        dragStart=null;
      }
    },{passive:true});
    const clearDrag=()=>{dragStart=null;};
    canvasEl?.addEventListener('pointerup',clearDrag,{passive:true});
    canvasEl?.addEventListener('pointercancel',clearDrag,{passive:true});
    window.addEventListener('document-shown',()=>{userAdjustedView=false;scheduleAutoFit(true);});
    window.addEventListener('viewer-level',()=>{userAdjustedView=false;scheduleAutoFit(true);});
    ui.slots.schematic?.onVisibility?.(visible=>{
      if(!visible)return;
      if(schematicNeedsFit||!userAdjustedView){
        requestAnimationFrame(()=>scheduleAutoFit(schematicNeedsFit));
      }
    });
    if(canvasEl&&typeof ResizeObserver==='function'){
      const fitRo=new ResizeObserver(()=>{
        const w=canvasEl.clientWidth,h=canvasEl.clientHeight;
        if(w<=60||h<=60){schematicNeedsFit=true;return;}
        if(schematicNeedsFit||(!userAdjustedView&&(Math.abs(w-lastFitW)>12||Math.abs(h-lastFitH)>12))){
          scheduleAutoFit(schematicNeedsFit);
        }
      });
      fitRo.observe(canvasEl);
    }
  }
  async function sendCommentsPromptToAi(prompt){
    const prefs=resolveEffectiveOnboardingPrefs();
    if(prefs.agentMode==='mcp'){
      try{
        await navigator.clipboard?.writeText?.(prompt);
        ui.notify('已复制原生 @RNL 批注指令，直接粘贴到外部 MCP Agent 客户端即可修改电路。');
        return;
      }catch{}
    }
    ui.slots.ai.setVisible(true);
    const ai=await aiLoader.ensure().catch(()=>null);
    if(ai?.queueDraft){
      ai.queueDraft({prompt});
      ui.notify('已将原生 RNL 原理图批注填入 AI 对话框，按回车即可让 Agent 修改电路。');
    }else{
      try{await navigator.clipboard?.writeText?.(prompt);}catch{}
      ui.notify('AI 面板未连接，已将批注指令复制到剪贴板。',{kind:'warning'});
    }
  }
  mountSchematicAnnotator({
    drawingHost:document.querySelector('main.drawing'),
    notify:ui.notify,
    onSendToAi:sendCommentsPromptToAi,
  });
  document.body.dataset.studioState='ready';
  if(loadSpiceOwlSession(window.sessionStorage)){
    void host.spiceowlConnector.tryRestoreSession().then(restored=>{
      if(restored){
        $('studio-identity').textContent='本机已连接';
        void reportSchematicStatus();
        void aiLoader.ensure().catch(()=>{});
        workspaceHub?.update();
      }
    }).catch(()=>{});
  }
  // Auto-show two voltage references after the shared catalog has loaded.
  function showReferenceTraces(){
    referenceObserver?.disconnect();
    const ready=()=>{if(!referenceActive()||onboardingWaves)return true;const buttons=ui.slots.waveforms.element.querySelectorAll('[data-signal-id]');if(buttons.length>=2){buttons[0].click();buttons[1].click();return true;}return false;};
    if(!ready()){const observer=new MutationObserver(()=>{if(ready())observer.disconnect();});referenceObserver=observer;observer.observe(ui.slots.waveforms.element,{subtree:true,childList:true});setTimeout(()=>observer.disconnect(),10000);}
  }
  if(!otaResults?.views?.length)showReferenceTraces();
  function applyOnboardingPreferences(prefs,{applyLayout=false,announce=false}={}){
    if(!prefs)return;
    document.body.dataset.agentMode=prefs.agentMode;
    document.body.dataset.workspaceStart=prefs.workspaceStart;
    document.body.dataset.remoteMode=prefs.remoteMode;
    if(applyLayout&&typeof ui.applyWorkspaceStartLayout==='function'){
      ui.applyWorkspaceStartLayout(prefs.workspaceStart,prefs.agentMode);
    }
    if(prefs.agentMode==='mcp'&&(applyLayout||prefs.completed)){
      setSidebar(false);
      requestAnimationFrame(()=>{try{fit();}catch{}});
    }
    ui.syncStageDock?.();
    if(announce){
      ui.notify(`已保存偏好：${formatOnboardingSummary(prefs)}`);
    }
  }
  function launchOnboarding({force=false}={}){
    return openOnboardingWizard({
      doc:document,
      force,
      onComplete:prefs=>applyOnboardingPreferences(prefs,{applyLayout:true,announce:true}),
    });
  }
  const startupOnboardingPrefs=resolveEffectiveOnboardingPrefs();
  ui.setStageSwitchHandler?.(id=>{
    if(id==='schematic'){
      const wasHidden=!ui.slots.schematic?.isVisible?.();
      ui.slots.schematic?.setVisible(true);
      if(wasHidden)requestAnimationFrame(()=>{try{fit();}catch{}});
    }else if(id==='waveforms'){
      ui.slots.waveforms?.setVisible(true);
      if(referenceActive())void mountReferenceWaves();
    }else if(id==='simulation'){
      showSpiceOwl({});
    }else if(id==='versions'){
      ui.slots.versions?.setVisible(true);
      void versionLoader.ensure();
    }else if(id==='veriloga'){
      ui.slots.veriloga?.setVisible(true);
      syncAvailableVerilogA();
    }else if(id==='ai'){
      ui.slots.ai?.setVisible(true);
      void aiLoader.ensure();
    }
  });
  applyOnboardingPreferences(startupOnboardingPrefs,{applyLayout:false,announce:false});
  ui.syncStageDock?.();
  registerSchematicCommentsPlugin({
    ui,
    getCircuitName:()=>activeLibrary?.cell?.name||importedProject?.label||'5T-OTA',
    onSendToAi:sendCommentsPromptToAi,
    notify:ui.notify,
  });
  if(new URLSearchParams(location.search).get('comments')==='1'){
    ui.orchestratePanels?.({open:['schematic','rnl-comments'],focus:'rnl-comments'});
  }
  if(!startupOnboardingPrefs.completed){
    queueMicrotask(()=>{void launchOnboarding({force:false});});
  }
  window.CircuitGitDemo=Object.freeze({getContext:contextAdapter.getContext,get reference(){return referenceActive();},getLibrarySelection:()=>activeLibrary?{library:activeLibrary.library.id,cell:activeLibrary.cell.id,view:activeLibrary.view.id,files:[...activeLibrary.bundle.paths]}:null,openOnboarding:()=>launchOnboarding({force:true}),getOnboardingPrefs:()=>readOnboardingPrefs()});
  return host;
}
