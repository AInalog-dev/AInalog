import {createAgentAssistance} from '../ai/assistance.js';
import {createLayout} from '../studio/layout.js';
import {mount as mountAgentConnections} from '../studio/agent-connections/index.js';
import {mountWorkspaceHub} from '../studio/workspace-hub.js';
import {mountWelcomeGuide} from '../studio/welcome-guide.js';
import {buildImportedRnlSource,createProjectImporter} from '../studio/project-import.js';
import {
  loadImportedSnapshot,
  mountImportedLayoutActions,
  resolveImportedSchematic,
  saveImportedSnapshot,
} from '../studio/import-actions.js';
import {autoLayoutNetlist} from '../studio/rnl-autolayout/client.js';
import {detectNetlistDialect} from '../studio/rnl-autolayout/prepare.js';
import {whenVisible} from '../studio/lazy-slot.js';
import {mountWorkflowLink} from '../studio/workflow-link.js';
import {openSource,showBuilt,adoptSource,isLoading} from '../vendor/rnl-viewer/open.js';
import {doc,current,selected} from '../vendor/rnl-viewer/state.js';
import {dirtyPaths,unappliedPaths,resetBuffers,hasBuffer,fileText} from '../vendor/rnl-viewer/edits.js';
import {shell} from '../vendor/rnl-viewer/shell.js';
import {sourceOpened} from '../vendor/rnl-viewer/pool.js';
import {previewing} from '../vendor/rnl-viewer/solve.js';
import {fit,view} from '../vendor/rnl-viewer/drawing.js';
import {setPane,setSidebar} from '../vendor/rnl-viewer/panels.js';
import {registerStudioCommand} from '../vendor/rnl-viewer/commands.js';
import {setBackground} from '../vendor/rnl-viewer/background.js';
import {sha256} from '../core.js';
import {reference,referenceWindow} from './reference.js';
import {mountLibraryManager} from '../library/panel.js';
import {createLibraryClient,formatLibraryName,formatViewLabel} from '../library/model.js';
import {isVerilogAFile,indexLibraryVerilogAFiles,indexSnapshotVerilogAFiles,resolveVerilogAModel} from '../library/veriloga.js';
import {mountVerilogAPanel,attachSchematicVerilogAJump} from '../studio/veriloga-viewer.js';
import {mountSchematicSidebar} from '../studio/sidebar.js';
import {mountSchematicEditor} from '../studio/schematic-editor/controller.js';
import {createLibraryBridge} from '../remote/library-bridge.js';
import {loadSessionGrant} from '../remote/pair.js';
import {createSpiceOwlConnectorManager,loadSpiceOwlSession} from '../remote/spiceowl-connector.js';
import {createOnboardingBridge,snapshotOnboardingSource} from '../remote/onboarding-bridge.js';
import {createOnboardingSync} from '../remote/onboarding-sync.js';
import {createSpiceOwlAdapter} from '../remote/spiceowl-adapter.js';
import {openSpiceOwlRunWaveforms} from '../remote/spiceowl-waveforms.js';
import {mountSpiceOwlPanel} from '../../../modules/simulation/spiceowl-panel.js';
import {onboardingWaveformsAvailable} from '../../../modules/simulation/environment/model.js';
import {environmentAgentAssistance} from '../../../modules/simulation/agent-assistance.js';
import {mountMultiStripView} from '../../../modules/waveforms/strips.js';
import {applyDesignVariableEdit,createLiveCoDesignSync} from '../../../modules/workspace/live-sync.js';
import {mountSchematicLiveOverlay} from '../studio/schematic-editor/live-diff.js';
import {mountLiveActivityStrip} from '../studio/live-activity.js';
import {confirmLeave} from '../vendor/rnl-viewer/editor.js';
import {enterRoot} from '../vendor/rnl-viewer/subcircuits.js';

const REPO='https://github.com/ChipDock-dev/ChipDock';
const RUN='ota-5t-ngspice-v2';
const PATH='/five-t-ota.scs';
const signals=[
  {id:'vinp',label:'V(vinp)',psf_name:'vinp',unit:'V',quantity:'voltage'},
  {id:'vout',label:'V(vout)',psf_name:'vout',unit:'V',quantity:'voltage'},
  {id:'tail',label:'V(tail)',psf_name:'tail',unit:'V',quantity:'voltage'},
].map(s=>({...s,status:'available',analysis:'tran',domain:[0,180e-9]}));

function dialog(title,content) {
  const d=document.createElement('dialog');d.className='demo-dialog';d.setAttribute('aria-label',title);const h=document.createElement('h2');h.textContent=title;
  const close=document.createElement('button');close.textContent='关闭';close.onclick=()=>{d.close();d.remove();};
  d.append(h,content,close);document.body.append(d);d.addEventListener('cancel',()=>d.remove(),{once:true});d.showModal();return d;
}

/** Static RC demo. A separate AI node connection starts only after explicit user authorization. */
export async function mountStudio({ui:providedUI}={}) {
  const css=document.createElement('link');css.rel='stylesheet';css.href=new URL('./style.css',import.meta.url);document.head.append(css);
  const ui=providedUI||await createLayout(),agentAssistance=createAgentAssistance({slot:ui.slots.ai,notify:ui.notify});document.body.classList.add('circuitgit-demo');document.title='ChipDock';
  // Dockview can temporarily detach inactive tab containers. Resolve owned controls
  // within their panel roots, including while restoring a saved layout.
  const $=id=>document.getElementById(id)||Object.values(ui.slots).map(slot=>slot.element?.querySelector('#'+id)).find(Boolean);
  const brand=document.querySelector('.studio-brand');
  brand.replaceChildren();const image=document.createElement('img');image.src=new URL('../branding/chipdock.svg',import.meta.url);image.alt='';const brandLabel=document.createElement('span');brandLabel.textContent='ChipDock';brand.append(image,brandLabel);
  $('studio-project').replaceChildren(new Option('5T-OTA · 五管跨导运放','five-t-ota'));$('studio-project').disabled=true;
  $('studio-entry').replaceChildren(new Option('RNL 原理图 (0.18µm BSIM3)','five-t-ota'));$('studio-entry').disabled=true;
  $('studio-run').replaceChildren(new Option('ngspice-47 · v2 优化版','ota-5t-ngspice-v2'));$('studio-run').disabled=true;
  $('studio-identity').textContent='网页模式';$('studio-identity').className='demo-badge';
  const repository=document.createElement('a');repository.href=REPO;repository.target='_blank';repository.rel='noopener';repository.className='demo-link';repository.title='打开 ChipDock GitHub 仓库';repository.setAttribute('aria-label','GitHub');repository.innerHTML='<svg viewBox="0 0 16 16" width="14" height="14" fill="currentColor" aria-hidden="true"><path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0 0 16 8c0-4.42-3.58-8-8-8z"/></svg>';$('studio-toolbar').append(repository);
  const fav=document.createElement('link');fav.rel='icon';fav.type='image/svg+xml';fav.href=new URL('../branding/chipdock-small.svg',import.meta.url);document.head.append(fav);
  const wfCss=document.createElement('link');wfCss.rel='stylesheet';wfCss.href=new URL('../../../modules/waveforms/style.css',import.meta.url);document.head.append(wfCss);
  const [baseText,otaResults]=await Promise.all([
    fetch(new URL('./five-t-ota.scs',import.meta.url)).then(r=>{if(!r.ok)throw Error('5T-OTA example unavailable');return r.text();}),
    fetch(new URL('./ota-results.json',import.meta.url)).then(r=>r.ok?r.json():null).catch(()=>null),
  ]);
  let source=baseText,hash=await sha256(source),points=null,plotController=null,mode='none',multiStripMount=null;
  const referenceSource=(text=source)=>({
    name:'five-t-ota.scs',
    path:PATH,
    text,
    temporary:true,
    open:async()=>({path:PATH,text}),
    read:async requested=>requested===PATH?text:null,
    files:new Map([[PATH,()=>new Blob([text],{type:'text/plain'})]]),
  });
  let activeLibrary=null,importedProject=null,versionSelection=null,libraryVersions=null,switching=false,waveformMount=null,referenceObserver=null,onboardingWaves=false,onboardingWaveEpoch=0;
  let loadedWatch=null,hotTask=null,hotController=null,hotQueued=false,hotDeferred=false,hotNotice='';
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
  const host={version:1,agentAssistance,requestAgentAssistance:request=>agentAssistance.request(request),slots:ui.slots,context:contextAdapter,notify:ui.notify,registerCommand:register,
    getRuns:()=>referenceActive()?jobs:[],refresh:async()=>{},selectRun:async id=>{requireReference(id);context.run={runId:id};emit();},
    plot:{attach(controller){plotController=controller;controller.setPlotMode(mode);return()=>controller.destroy();}}};
  const workflowLink=mountWorkflowLink(host);
  window.addEventListener('pagehide',()=>workflowLink.destroy(),{once:true});
  host.libraryBridge=createLibraryBridge();
  host.spiceowlConnector=createSpiceOwlConnectorManager({win:window});
  let pairedFromOnboarding=null,remoteAI=null,workspaceHub=null,welcomeGuide=null,projectImporter=null;
  host.onboarding=createOnboardingBridge({
    win:window,
    onPaired:({client,info,local})=>{
      pairedFromOnboarding={client,info,local};
      if(info?.capabilities?.library_workflow===true)host.libraryBridge.bind(client,{supported:local});
      if(remoteAI)void remoteAI.adoptClient(client,info,{local});
      workspaceHub?.update();welcomeGuide?.update();
    },
    onDisconnected:()=>{
      pairedFromOnboarding=null;
      host.libraryBridge.unbind();
      workspaceHub?.update();welcomeGuide?.update();
    },
  });
  host.getOnboardingSource=()=>snapshotOnboardingSource(doc,{hasBuffer,fileText});
  host.prepareOnboardingWaveformSlot=()=>{stopReference();onboardingWaves=true;ui.slots.waveforms.setVisible(true);};
  host.openOnboardingWaveforms=async payload=>{
    const generation=++onboardingWaveEpoch;
    const {openOnboardingWaveforms}=await import('../remote/onboarding-waveforms.js');
    if(generation!==onboardingWaveEpoch)return null;
    const waveformHost={...host,prepareOnboardingWaveformSlot(){if(generation!==onboardingWaveEpoch)throw Error('波形打开请求已被新的选择取代。');host.prepareOnboardingWaveformSlot();}};
    const handle=await openOnboardingWaveforms(waveformHost,payload);
    if(generation!==onboardingWaveEpoch){handle?.destroy();return null;}
    waveformMount=handle;return handle;
  };
  host.onboardingSync=createOnboardingSync({bridge:host.onboarding,getSource:host.getOnboardingSource,openWaveforms:host.openOnboardingWaveforms});
  host.spiceowl=createSpiceOwlAdapter({spiceowlConnector:host.spiceowlConnector,onboarding:host.onboarding,win:window});
  const openExternalLoopback=url=>{
    try{
      const u=new URL(url);
      if(u.protocol!=='http:'||!['127.0.0.1','localhost'].includes(u.hostname))throw Error('仅允许打开本机 SpiceOwl 页面。');
      const opened=window.open(u.href,'_blank','noopener');
      if(opened)opened.opener=null;
    }catch(e){ui.notify(e?.message||'无法打开独立窗口',{kind:'warning'});}
  };
  const buildSpiceOwlCircuit=()=>{
    const liveSnap=host.getOnboardingSource?.();
    if(importedProject){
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
          cell_name:importedProject.fileName.replace(/\.[^.]+$/,''),
          file_name:importedProject.fileName,
          netlist_text:liveSnap?.text||importedProject.text,
          ...(importedProject.supportFiles&&Object.keys(importedProject.supportFiles).length?{support_files:importedProject.supportFiles}:{}),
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
      const snap=activeLibrary.bundle?.source?.snapshot||{};
      const support={};
      let supportCount=0;
      for(const [k,v] of Object.entries(snap)){
        const rel=k.replace(/^\/+/,'');
        if(!rel||rel===entryPath||rel.includes('..')||typeof v!=='string')continue;
        if(supportCount>=48)break;
        support[rel]=v;
        supportCount++;
      }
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
          netlist_text:liveSnap?.text||activeLibrary.bundle.text,
          ...(supportCount?{support_files:support}:{}),
          ...(activeLibrary.base_commit&&/^[a-f0-9]{40}$/.test(activeLibrary.base_commit)?{source_commit:activeLibrary.base_commit}:{}),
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
    const rawPrompt=typeof req?.prompt==='string'&&req.prompt.trim()?req.prompt.trim():'请协助分析当前 SpiceOwl 仿真状态。';
    const prompt=rawPrompt.length>650?rawPrompt.slice(0,650)+'…':rawPrompt;
    const kind=req?.action==='watch_script_edit'?'environment':'diagnosis';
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
    };
    return host.requestAgentAssistance({kind,prompt,context:ctx});
  };
  const handleSpiceOwlImportRnl=async msg=>{
    if(!msg||typeof msg.text!=='string'||!msg.text.trim())throw Error('SpiceOwl 未返回有效的 RNL/Spectre 网表文本。');
    return importNetlistProject({
      origin:msg.ssh_target?'ssh':'local',
      projectName:msg.project_name||msg.cell_name||msg.file_name||'Virtuoso Export',
      fileName:msg.file_name||'exported_schematic.scs',
      text:msg.text,
      supportFiles:msg.support_files&&typeof msg.support_files==='object'?msg.support_files:{},
      sshTarget:msg.ssh_target||null,
      remotePath:msg.remote_path||null,
      fromSchematic:Boolean(msg.from_schematic??true),
      maestroApplied:Boolean(msg.maestro_applied),
      rnlApplied:Boolean(msg.rnl_applied??true),
      rnlStats:msg.rnl_stats||null,
    });
  };
  const handleSpiceOwlOpenWaveforms=async(runId,runMeta)=>{
    const generation=++onboardingWaveEpoch;
    const waveformHost={...host,prepareOnboardingWaveformSlot(){if(generation!==onboardingWaveEpoch)throw Error('波形打开请求已被新的选择取代。');host.prepareOnboardingWaveformSlot();}};
    const handle=await openSpiceOwlRunWaveforms(waveformHost,host.spiceowl,runId,runMeta);
    if(generation!==onboardingWaveEpoch){handle?.destroy?.();return null;}
    waveformMount=handle;return handle;
  };
  const simulationShell=document.createElement('section');simulationShell.className='ic-sim-panel';simulationShell.setAttribute('aria-label','仿真配置与任务');
  const simulationNav=document.createElement('nav');simulationNav.className='ic-sim-nav';simulationNav.setAttribute('aria-label','仿真工作流');
  const spiceowlTab=document.createElement('button'),environmentTab=document.createElement('button'),runsTab=document.createElement('button');
  spiceowlTab.type=environmentTab.type=runsTab.type='button';
  spiceowlTab.textContent='SpiceOwl';spiceowlTab.dataset.field='page-spiceowl';
  environmentTab.textContent='经典向导';environmentTab.dataset.field='page-environment';
  runsTab.textContent='历史波形';runsTab.dataset.field='page-runs';
  simulationNav.append(spiceowlTab,environmentTab,runsTab);
  simulationNav.style.gridTemplateColumns='repeat(3,minmax(0,1fr))';
  const spiceowlPage=document.createElement('div'),environmentPage=document.createElement('div'),runsPage=document.createElement('div');
  spiceowlPage.className=environmentPage.className=runsPage.className='ic-sim-page';
  spiceowlPage.dataset.page='spiceowl';environmentPage.dataset.page='environment';runsPage.dataset.page='runs';
  const circuitSummary=document.createElement('section');circuitSummary.className='ic-sim-circuit-bar';
  const environmentRoot=document.createElement('section');
  environmentPage.append(circuitSummary,environmentRoot);
  simulationShell.append(simulationNav,spiceowlPage,environmentPage,runsPage);ui.slots.simulation.element.replaceChildren(simulationShell);
  const simulationStyle=document.createElement('link');simulationStyle.rel='stylesheet';simulationStyle.href=new URL('../../../modules/simulation/style.css',import.meta.url);document.head.append(simulationStyle);
  const spiceowlPanel=mountSpiceOwlPanel(spiceowlPage,{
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
  let simulationPage='spiceowl',environmentMount=null,unregisterEnvironment=null;
  function renderCircuitSummary(){
    circuitSummary.replaceChildren();
    const el=(tag,text,cls)=>{const n=document.createElement(tag);if(text!==undefined)n.textContent=text;if(cls)n.className=cls;return n;};
    const head=el('div',undefined,'ic-sim-circuit-head');
    const titleWrap=el('div',undefined,'ic-sim-circuit-title');
    const actions=el('div',undefined,'ic-sim-circuit-actions');
    if(importedProject){
      titleWrap.append(
        el('strong',importedProject.fileName),
        el('span',importedProject.origin==='ssh'?`SSH · ${importedProject.sshTarget}`:'本地导入','ic-sim-status active'),
      );
      const metaBits=[
        importedProject.origin==='ssh'?(importedProject.remotePath||importedProject.fileName):importedProject.name,
        importedProject.rnlApplied&&importedProject.rnlStats?`Virtuoso 原图坐标（${importedProject.rnlStats.cells||1} 级 · ${importedProject.rnlStats.placed||0} 器件 · ${importedProject.rnlStats.wires||0} 连线）`:'',
        importedProject.autoLayoutApplied&&importedProject.autoLayoutStats?`RNL Solver 自动布局（${importedProject.autoLayoutStats.placedInstances}/${importedProject.autoLayoutStats.instances} 器件）`:'',
        importedProject.maestroApplied?'已合并 Maestro 仿真配置':'',
        importedProject.supportCount?`含 ${importedProject.supportCount} 个依赖`:'',
      ].filter(Boolean);
      const meta=metaBits.join(' · ');
      const reimp=el('button','更换网表','ic-sim-quiet');reimp.type='button';
      reimp.onclick=()=>projectImporter?.open(importedProject.origin==='ssh'?'ssh':'local');
      actions.append(reimp);
      head.append(titleWrap,actions);
      circuitSummary.append(head,el('p',meta,'ic-sim-note'));
    }else if(activeLibrary){
      const libLabel=formatLibraryName(activeLibrary.library);
      titleWrap.append(
        el('strong',activeLibrary.cell.name),
        el('span',libLabel,'ic-sim-status active'),
      );
      const vaCount=activeLibrary.cell.views?.flatMap(v=>v.files||[]).filter(isVerilogAFile).length||0;
      const meta=[
        `${activeLibrary.bundle.paths.length} 个电路文件`,
        vaCount?`含 Verilog-A 模型`:'',
        activeLibrary.cell.requires_external_models?'需匹配远端 PDK 模型':'',
      ].filter(Boolean).join(' · ');
      const browse=el('button','切换项目','ic-sim-quiet');browse.type='button';
      browse.onclick=()=>libraryManager?.show();
      const imp=el('button','导入网表','ic-sim-quiet');imp.type='button';
      imp.onclick=()=>projectImporter?.open('local');
      actions.append(browse,imp);
      head.append(titleWrap,actions);
      circuitSummary.append(head,el('p',meta,'ic-sim-note'));
    }else{
      titleWrap.append(
        el('strong','当前画布 · RC 入门示例'),
        el('span','未导入工程','ic-sim-status'),
      );
      const openAdc=el('button','打开 1G 12-bit ADC','ic-sim-quiet');openAdc.type='button';
      openAdc.onclick=()=>void host.openProjectCanvas({libraryId:'pipetisar-real',cellId:'TB_PIPE_RS9_N06'});
      const imp=el('button','导入网表…','ic-sim-quiet');imp.type='button';
      imp.onclick=()=>projectImporter?.open('local');
      actions.append(openAdc,imp);
      head.append(titleWrap,actions);
      circuitSummary.append(head,el('p','可导入本地 / SSH 任意 Spectre 或 SPICE 网表，或打开电路库项目后配置远端仿真。','ic-sim-note'));
    }
  }
  function renderRunsTab(){
    const envSession=environmentMount?.controller?.state?.session||null,envJob=envSession?.job||null;
    runsTab.textContent=envJob?'运行与波形 · 1':'运行与波形';
    runsPage.replaceChildren();
    const el=(tag,text,cls)=>{const n=document.createElement(tag);if(text!==undefined)n.textContent=text;if(cls)n.className=cls;return n;};
    if(envJob){
      const card=el('article',undefined,'ic-sim-job is-onboarding-run');
      const head=el('div',undefined,'ic-sim-section-head');
      head.append(el('h3',`${envSession.source?.file_name||'当前网表'} · ${envJob.configuration||'远端仿真'}`),el('span',envJob.state||'已提交','ic-sim-status'));
      card.append(head);
      const known=el('div',undefined,'ic-sim-known-data');
      known.append(el('span','远端 SSH / SpiceOwl','ic-sim-status'));
      if(envJob.execution_target)known.append(el('span','主机 '+envJob.execution_target,'ic-sim-status'));
      const waveReady=onboardingWaveformsAvailable({intake:envSession,job:envJob});
      if(waveReady)known.append(el('span','波形就绪 · 支持原理图点选探针','ic-sim-status'));
      card.append(known);
      const bar=el('div',undefined,'ic-sim-toolbar');
      if(waveReady){
        const waveBtn=el('button','查看波形（原理图探针）','ic-sim-primary');waveBtn.type='button';
        waveBtn.onclick=()=>void host.openOnboardingWaveforms({intake:envSession,job:envJob}).catch(e=>ui.notify(e.message,{kind:'error'}));
        bar.append(waveBtn);
      }
      const refreshBtn=el('button','刷新远端状态');refreshBtn.type='button';
      refreshBtn.onclick=()=>void environmentMount.controller.inspect().catch(e=>ui.notify(e.message,{kind:'error'}));
      const detailBtn=el('button','环境与分析详情 →','ic-sim-quiet');detailBtn.type='button';
      detailBtn.onclick=()=>{simulationPage='environment';renderSimulationPage();};
      const aiBtn=el('button','请 AI 诊断','ic-sim-quiet');aiBtn.type='button';
      aiBtn.onclick=()=>void host.requestAgentAssistance(environmentAgentAssistance('diagnosis',environmentMount.controller.state,environmentMount.controller.agentEditor)).catch(e=>ui.notify(e.message,{kind:'error'}));
      bar.append(refreshBtn,detailBtn,aiBtn);card.append(bar);runsPage.append(card);
    }else{
      const empty=el('section',undefined,'ic-sim-card');
      empty.append(el('h3','尚无远端仿真运行记录'),el('p',host.onboarding.getState().connected?'在「环境与配置」中导入网表、探测 SSH 服务器并提交仿真后，运行进度、结果报告与原理图点选波形会显示在这里。':'连接本机连接器即可通过你的 SSH 配置在远端 EDA 服务器上运行 Spectre 仿真，并在本网页直接点图查看波形。','ic-sim-note'));
      const bar=el('div',undefined,'ic-sim-toolbar');
      if(!host.onboarding.getState().connected){
        const connBtn=el('button','连接本机 SSH 服务器…','ic-sim-primary');connBtn.type='button';
        connBtn.onclick=()=>workspaceHub?.requireConnector('远端 SSH 服务器仿真');
        bar.append(connBtn);
      }
      const goEnv=el('button','前往环境与配置 →');goEnv.type='button';
      goEnv.onclick=()=>void showEnvironment().catch(panelError);
      bar.append(goEnv);empty.append(bar);runsPage.append(empty);
    }
  }
  function renderSimulationPage(){
    if(!['spiceowl','environment','runs'].includes(simulationPage))simulationPage='spiceowl';
    spiceowlPage.hidden=simulationPage!=='spiceowl';
    environmentPage.hidden=simulationPage!=='environment';
    runsPage.hidden=simulationPage!=='runs';
    for(const [tab,id] of [[spiceowlTab,'spiceowl'],[environmentTab,'environment'],[runsTab,'runs']]){tab.classList.toggle('is-active',simulationPage===id);tab.setAttribute('aria-pressed',String(simulationPage===id));}
    spiceowlPanel.render();
    renderCircuitSummary();
    renderRunsTab();
  }
  const environmentLoader=whenVisible(ui.slots.simulation,async()=>{
    environmentRoot.textContent='正在打开环境配置…';
    try{const {mountEnvironmentWizard}=await import('../../../modules/simulation/environment/panel.js');
      environmentMount=mountEnvironmentWizard(environmentRoot,{requestAgentAssistance:host.requestAgentAssistance,adapter:host.onboarding,pendingStore:host.onboarding.pendingStore,getSource:host.getOnboardingSource,openWaveforms:host.openOnboardingWaveforms,onRequireConnector:feature=>workspaceHub?.requireConnector(feature),onOpenSshSetup:()=>host.onboarding.openSshSetup(),notify:ui.notify,onRun:job=>{renderRunsTab();ui.notify('远端仿真已提交：'+(job.job_id||job.run_id||'')+'；可在「历史波形」跟踪进度。');}});
      unregisterEnvironment=host.onboardingSync.register(environmentMount.controller);renderRunsTab();return environmentMount;
    }catch(error){environmentRoot.textContent='环境配置加载失败：'+error.message;throw error;}
  },{onError:error=>ui.notify(error.message,{kind:'error'})});
  const offOnboardingSync=host.onboardingSync.subscribe(()=>renderRunsTab());
  const offOnboardingState=host.onboarding.subscribe(()=>{
    const connected=host.onboarding.getState().connected||host.libraryBridge.getState().connected||Boolean(remoteAI?.getConnectionState?.().connected);
    $('studio-identity').textContent=connected?'本机已连接':'网页模式';
    renderRunsTab();
    spiceowlPanel.render();
  });
  function showSpiceOwl(opts={}){
    simulationPage='spiceowl';renderSimulationPage();ui.slots.simulation.setVisible(true);
    if(opts.expand)void spiceowlPanel.expand(opts);
  }
  async function showEnvironment(){
    simulationPage='environment';renderSimulationPage();ui.slots.simulation.setVisible(true);return environmentLoader.ensure();
  }
  function showRuns(){simulationPage='runs';renderSimulationPage();ui.slots.simulation.setVisible(true);void environmentLoader.ensure().then(renderRunsTab).catch(()=>{});}
  spiceowlTab.onclick=()=>showSpiceOwl();
  environmentTab.onclick=()=>void showEnvironment().catch(error=>ui.notify(error.message,{kind:'error'}));runsTab.onclick=showRuns;renderSimulationPage();
  window.addEventListener('pagehide',()=>{liveActivityStrip?.destroy();liveSync?.destroy();schematicOverlay?.destroy();offOnboardingSync?.();offOnboardingState?.();spiceowlPanel?.destroy();host.spiceowl?.destroy();verilogaJump?.destroy();verilogaPanel?.destroy();importedLayoutActions?.destroy();projectImporter?.destroy();welcomeGuide?.destroy();workspaceHub?.destroy();agentAssistance.destroy();aiLoader.dispose();environmentLoader.dispose();unregisterEnvironment?.();environmentMount?.destroy();host.onboardingSync.destroy();host.onboarding.disconnect();},{once:true});
  let waveModule=null,waveMountTask=null;
  const schematicOverlay=mountSchematicLiveOverlay(document.getElementById('canvas')||document.getElementById('app'));
  host.setSchematicDcAnnotation=(data,config)=>schematicOverlay.setDcAnnotation(data,config);
  host.setSchematicDcConfig=config=>schematicOverlay.setDcConfig(config);
  host.getSchematicDcState=()=>schematicOverlay.getDcState();
  const liveSync=createLiveCoDesignSync({
    initialSteps:otaResults?.codesign_steps||[],
    isHumanEditing:()=>Boolean(dirtyPaths().length||unappliedPaths().length||schematicEditor?.isDirty?.()),
    pollFn:async afterSeq=>{
      const client=remoteAI?.getClient?.()||pairedFromOnboarding?.client;
      if(!client)return {events:[]};
      return client.request(`/api/workspace/activity?after=${afterSeq}`);
    },
  });
  const liveActivityStrip=mountLiveActivityStrip(document.querySelector('body > .statusbar'),liveSync);
  host.liveSync=liveSync;
  host.onLiveCoDesignEvent=ev=>liveSync.ingest(ev);
  liveSync.onSchematicStep(ev=>{
    schematicOverlay.showChanges(ev.changes||[],{title:ev.title});
    if(ev.meta?.reload_circuitgit_entry&&host.spiceowlConnector.getState().connected){
      const soClient=host.spiceowlConnector.getClient();
      if(soClient){
        void soClient.request('/api/library/circuitgit-entry',{timeout:10000}).then(res=>{
          if(res?.active&&res.entry?.netlist_text){
            void handleSpiceOwlImportRnl({
              text:res.entry.netlist_text,
              file_name:res.entry.file_name,
              project_name:res.entry.project_name,
              cell_name:res.entry.cell_name,
              support_files:res.entry.support_files,
              ssh_target:res.entry.ssh_target,
              remote_path:res.entry.remote_path,
              rnl_applied:false,
            }).catch(()=>{});
          }
        }).catch(()=>{});
      }
    }
  });
  liveSync.onSimulationStep(()=>{
    if(host.spiceowl.isConnected())void spiceowlPanel.refresh({silent:true});
  });
  liveSync.onWaveformStep(ev=>{
    if(ev.waveforms?.run_id&&host.spiceowl.isConnected()){
      void handleSpiceOwlOpenWaveforms(ev.waveforms.run_id,ev.waveforms.run||null).catch(()=>{});
      return;
    }
    if(multiStripMount&&ev.waveforms?.view_id){
      multiStripMount.setView(ev.waveforms.view_id,{compare:typeof ev.waveforms.compare_prev==='boolean'?ev.waveforms.compare_prev:null});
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
        });
        waveformMount=multiStripMount;
        return;
      }
      waveModule ||= await import('../studio/dockview/waveforms.js');
      if(!referenceActive()||waveformMount||onboardingWaves)return;
      waveformMount=waveModule.mount(host,{api,labels:{loaded:'已加载 5T-OTA 参考仿真数据。',
        catalog:'5T-OTA 仿真信号。',provenance:'ngspice-47 BSIM3v3 5T-OTA reference',
        measurement:'线性插值',dataNote:'由本机 ngspice-47 实跑提取。'}});
      showReferenceTraces();
    })();
    try{await waveMountTask;}finally{waveMountTask=null;}
  }
  const panelError=error=>ui.notify('面板加载失败：'+error.message,{kind:'warning'});
  const showWaves=shown=>{if(shown)void mountReferenceWaves().catch(panelError);};
  ui.slots.waveforms.onVisibility?.(showWaves);showWaves(ui.slots.waveforms.isVisible());

  const canOnboardingProbe=()=>onboardingWaves&&Boolean(waveformMount?.canProbe?.());
  function setMode(value){
    if(value!=='none'&&!canOnboardingProbe()&&(!referenceActive()||onboardingWaves)){
      const reason=onboardingWaves?waveformMount?.probeStatus?.()?.reason:null;
      throw Error(reason||'当前波形未建立电路节点映射，请从信号列表添加曲线。');
    }
    mode=value;plotController?.setPlotMode(value);if(onboardingWaves)waveformMount?.controller?.setPlotMode?.(value);
    $('studio-plot-state').hidden=value==='none';
    $('studio-plot-state').textContent=value==='voltage'?'电压探针 · Esc退出':value==='current'?(onboardingWaves?'电流探针 · Esc退出':'电流探针 · R0 端口1 · Esc退出'):'';
  }
  for(const [value,label] of [['voltage','电压探针：点击节点'],['current','电流探针：点击器件']])register({id:'plot.'+value,menu:'plot',label,enabled:()=>(referenceActive()&&!onboardingWaves)||canOnboardingProbe(),run:async()=>{
    if(canOnboardingProbe()){ui.slots.waveforms.setVisible(true);waveformMount.controller.openWindow();setMode(value);ui.notify(value==='voltage'?'远端波形电压探针：点击原理图节点；Esc 退出。':'远端波形电流探针：点击原理图器件；Esc 退出。');return;}
    if(!referenceActive()||onboardingWaves)throw Error('当前波形未建立电路节点映射。');
    ui.slots.waveforms.setVisible(true);await mountReferenceWaves();if(!referenceActive()||!plotController)return;plotController.openWindow();setMode(value);ui.notify(label);
  },checked:()=>mode===value});
  register({id:'plot.exit',menu:'plot',label:'退出探针 (Esc)',run:()=>setMode('none')});
  register({id:'window.reset',menu:'window',label:'恢复默认布局',run:()=>ui.resetLayout()});
  register({id:'git.history',menu:'git',label:'电路版本管理',run:async()=>{ui.slots.versions.setVisible(true);const versions=await versionLoader.ensure();await versions.activate();}});
  register({id:'project.source',menu:'project',label:'查看 / 下载当前网表',run:()=>showSource()});
  register({id:'simulation.spiceowl',menu:'simulation',label:'展开完整 SpiceOwl 仿真窗口',run:()=>showSpiceOwl({expand:true,page:'quickstart'})});
  register({id:'simulation.local',menu:'simulation',label:'如何连接本地仿真',run:()=>showGuide()});
  register({id:'simulation.environment',menu:'simulation',label:'连接服务器与匹配 PDK',run:showEnvironment});
  register({id:'simulation.runs',menu:'simulation',label:'运行记录与波形',run:showRuns});
  register({id:'window.help.demo',menu:'help',label:'ChipDock 演示与本地使用',run:()=>showGuide()});
  document.addEventListener('keydown',e=>{if(e.key==='Escape'&&mode!=='none'){setMode('none');ui.notify('已退出探针。');}});
  window.addEventListener('viewer-selection',()=>{
    if(mode==='none')return;
    if(onboardingWaves){
      if(dirtyPaths().length||unappliedPaths().length){ui.notify('当前原理图有未保存修改；远端波形探针已暂停。',{kind:'warning'});return;}
      const status=waveformMount?.probeStatus?.();
      if(!status?.ok){ui.notify(status?.reason||'当前画布与远端仿真源版本不一致；已暂停点选探针。',{kind:'warning'});return;}
      const object=doc?.objects[selected];if(!object)return;
      const expected=mode==='voltage'?'net':'instance';if(object.kind!==expected)return;
      const scope=doc.levels?.find(l=>l.host===object.level)?.kind==='file'?'(top)':(object.level_title||'(top)');
      const selection={kind:object.kind,name:object.name,scope,viewerSourcePath:context.file?.path||doc.path,nativeEntryId:status.entryId,occurrencePath:[],terminalName:null};
      context.selection=selection;emit();waveformMount.probe(selection);
      return;
    }
    if(doc?.path!==PATH||dirtyPaths().length||unappliedPaths().length){ui.notify('示例源已修改或已切换文档；请重置示例后使用参考探针。',{kind:'warning'});return;}
    const object=doc?.objects[selected];if(!object)return;
    const kind=mode==='voltage'?'net':'instance';if(object.kind!==kind)return;
    if(mode==='voltage'&&!['in','out'].includes(object.name)||mode==='current'&&object.name!=='R0'){ui.notify('此公开示例提供 V(in)、V(out) 与 I(R0:1)。');return;}
    context.selection={kind:mode==='current'?'terminal':'net',name:object.name,terminalName:mode==='current'?'1':null,
      scope:'(top)',viewerSourcePath:PATH,nativeEntryId:'rc-demo',occurrencePath:[]};emit();plotController.onSelection(contextAdapter.getContext());
  });
  function showSource(){
    if(schematicEditor){schematicEditor.openSourceEditor();return;}
    const area=document.createElement('textarea');area.readOnly=true;area.value=activeLibrary?activeLibrary.bundle.text:importedProject?importedProject.text:source;dialog(activeLibrary?activeLibrary.cell.name+' · '+formatViewLabel(activeLibrary.view):importedProject?importedProject.label:'当前网表源码',area);
  }
  function showGuide(){const e=document.createElement('div');e.className='demo-section';e.innerHTML=`<p><strong>ChipDock 网页工作台</strong>提供完整的原理图（RNL）、电路库、波形探针、远端 SSH 仿真（SpiceOwl）与 AI 助手（Codex / Claude / Gemini / ACP / MCP）协作体验。</p><p><strong>免安装功能</strong>：直接浏览电路库、查看与编辑原理图、点选参考波形并体验游标测量。</p><p><strong>复用本机 SpiceOwl Connector</strong>：ChipDock 直接复用 <strong>SpiceOwl Connector</strong>（<code>127.0.0.1:8765</code> / <code>spiceowl://start</code>），无需额外下载第二套连接器。装过 SpiceOwl 连接器的电脑点顶栏「连接本机」即可直接授权秒连。</p><p><a href="https://spiceowl-dev.github.io/spiceowl/workflow.html" target="_blank" rel="noopener">SpiceOwl Connector 安装与使用说明 ↗</a></p>`;dialog('ChipDock 使用说明',e);}
  $('studio-source-button').disabled=false;
  $('studio-source-button').onclick=showSource;
  let libraryManager=null,verilogaPanel=null,verilogaJump=null,schematicSidebar=null,schematicEditor=null,importedLayoutActions=null;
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
  libraryManager=mountLibraryManager({
    toolbar:$('studio-toolbar'),
    libraryPane:$('pane-files'),
    bridge:host.libraryBridge,
    onConnect:()=>void connectDirect(),
    onMutated:()=>{syncAvailableVerilogA();schematicSidebar?.refresh();},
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
    onSelection:value=>{versionSelection=value;emit();},
    notify:ui.notify,
  });
  verilogaJump=attachSchematicVerilogAJump({
    getDoc:()=>doc,
    getCurrent:()=>current,
    getSelected:()=>selected,
    getView:()=>view,
    isProbeActive:()=>mode!=='none',
    resolveMaster:masterName=>resolveVerilogAModel({
      masterName,
      importedProject,
      doc,
      libraries:libraryManager.getLibraries(),
      activeLibraryId:activeLibrary?.library?.id||null,
    }),
    openModel:(model,opts)=>verilogaPanel.openModel(model,opts),
  });
  schematicSidebar=mountSchematicSidebar({
    getProjectState:()=>({activeLibrary,importedProject,isReference:referenceActive()}),
    onOpenLibraryManager:()=>libraryManager.show(),
    onOpenImport:()=>projectImporter?.openLocal(),
    onOpenCell:({library,cell})=>{
      if(library?.id&&cell?.id)void libraryManager.openProjectTop(library.id,cell.id);
    },
    onOpenQuickProject:()=>{void host.openProjectCanvas({libraryId:'pipetisar-real'});},
    onOpenVerilogA:(model,opts)=>verilogaPanel.openModel(model,opts),
    onOpenSchematic:()=>{ui.slots.schematic?.setVisible(true);},
    onEditDesignVariable:async(variable,nextValue)=>{
      const currentText=referenceActive()?source:(importedProject?.text||activeLibrary?.bundle?.text||'');
      if(!currentText)throw Error('当前电路不支持直接编辑设计变量');
      const updated=applyDesignVariableEdit(currentText,variable,nextValue);
      if(referenceActive()){
        source=updated;
        hash=await sha256(source);
        await openSource(referenceSource(source),false,undefined,false,null,null,true);
        context={...context,file:{...context.file,currentTextSha256:hash,dirty:true}};emit();
        schematicSidebar?.refresh();
        liveSync.pushStep({
          actor:'human',
          kind:'schematic_edit',
          title:`修改设计变量 ${variable.name}: ${variable.value} → ${nextValue}`,
          project_id:'five-t-ota',
          file_path:PATH,
          source_sha256:hash,
          changes:[{target:variable.name,kind:'param',action:'modified',param:variable.name,before:variable.value,after:nextValue}],
        });
        ui.notify(`已更新 ${variable.name} = ${nextValue}（已保留全部原理图坐标；连接本机后可复跑仿真验证）。`);
      }else{
        ui.notify(`参数 ${variable.name} 已预检（连接本机电路库后可直接保存提交）。`);
      }
    },
    resolveVerilogA:masterName=>resolveVerilogAModel({
      masterName,
      importedProject,
      doc,
      libraries:libraryManager.getLibraries(),
      activeLibraryId:activeLibrary?.library?.id||null,
    }),
  });
  schematicEditor=mountSchematicEditor({
    getProjectContext:()=>({activeLibrary,importedProject,isReference:referenceActive()}),
    getLibraries:()=>libraryManager?.getLibraries?.()||[],
    getVerilogAModels:()=>{
      if(importedProject?.rnlSnapshot)return indexSnapshotVerilogAFiles(importedProject.rnlSnapshot).list;
      const libs=libraryManager?.getLibraries?.()||[];
      const preferred=activeLibrary?.library?.id||null;
      return libs.length?indexLibraryVerilogAFiles(libs,preferred).list:[];
    },
    getPdkSession:()=>environmentMount?.controller?.state?.session||host.onboarding?.getSessionState?.()||null,
    onOpenPdkSetup:()=>{void showEnvironment().catch(panelError);},
    isProbeActive:()=>mode!=='none',
    bridge:host.libraryBridge,
    onRequireConnector:feature=>workspaceHub?.requireConnector(feature),
    onDocumentUpdated:({filePath,text,dirty,source:nextSource})=>{
      if(filePath===PATH&&referenceActive()){
        source=text;
      }else if(activeLibrary?.bundle){
        activeLibrary={...activeLibrary,bundle:{...activeLibrary.bundle,source:nextSource,...(activeLibrary.bundle.source?.path===filePath?{text}:{})}};
      }else if(importedProject){
        importedProject={...importedProject,...(context.file?.path===filePath?{text}:{}),rnlSnapshot:nextSource?.snapshot||importedProject.rnlSnapshot};
        saveImportedSnapshot(importedProject);
        importedLayoutActions?.update();
      }
      context={...context,file:{...context.file,dirty:Boolean(dirty)}};emit();
      schematicSidebar?.refresh();
    },
    notify:ui.notify,
  });
  register({id:'project.save_pr',menu:'project',label:'提交 Pull Request (Ctrl+S)…',run:()=>schematicEditor?.openSavePr()});
  register({id:'help.schematic_shortcuts',menu:'help',label:'原理图编辑快捷键…',run:()=>schematicEditor?.showShortcutsHelp()});
  register({id:'window.veriloga',menu:'window',label:'Verilog-A 行为模型代码',run:()=>{ui.slots.veriloga.setVisible(true);void libraryManager.ensureLoaded().then(syncAvailableVerilogA).catch(()=>{});syncAvailableVerilogA();}});
  host.openLibraryManager=()=>libraryManager.show();
  host.openProjectCanvas=async({libraryId,cellId}={})=>{
    if(!libraryId)return false;
    if(libraryId==='basics'&&(cellId==='five-t-ota'||cellId==='rc-smoke')){
      if(referenceActive())return true;
      return openReference();
    }
    if(activeLibrary?.library.id===libraryId&&(!cellId||activeLibrary.cell.id===cellId))return true;
    return libraryManager.openProjectTop(libraryId,cellId||null);
  };
  for(const id of ['studio-project','studio-entry']){const label=$(id)?.closest('label');if(label){label.classList.add('demo-library-trigger');label.title='点击浏览并切换公开电路库';label.addEventListener('click',()=>libraryManager.show());}}
  register({id:'project.import.local',menu:'project',label:'导入本地网表 / 文件夹…',run:()=>projectImporter?.openLocal()});
  register({id:'project.import.ssh',menu:'project',label:'从 SSH 服务器导入网表…',run:()=>projectImporter?.openSsh()});
  register({id:'project.library',menu:'project',label:'Library Manager…',run:()=>libraryManager.show()});
  register({id:'project.reference',menu:'project',label:'返回 5T-OTA 示例',run:openReference});
  function stopReference(){
    onboardingWaves=false;
    setMode('none');referenceObserver?.disconnect();referenceObserver=null;multiStripMount=null;waveformMount?.destroy();waveformMount=null;plotController=null;schematicOverlay.setAnnotations(null);schematicOverlay.setDcAnnotation(null);
    const root=ui.slots.waveforms.element;root.replaceChildren();root.classList.remove('wf-panel','wf-minimal');root.removeAttribute('title');root.setAttribute('aria-label','库视图的数据状态');
    const empty=document.createElement('section');empty.className='cg-library-empty-wave';
    const heading=document.createElement('strong'),note=document.createElement('p');heading.textContent='此视图尚未关联仿真波形';note.textContent='公开原理图与仿真运行分别管理；连接本机即可通过 ngspice 或 SpiceOwl 实跑仿真。';empty.append(heading,note);root.append(empty);
  }
  function libraryInformation(){
    simulationPage='spiceowl';renderSimulationPage();
  }
  async function importNetlistProject(payload){
    if(switching)return false;
    if(!await confirmLeave('导入你的电路项目'))return false;
    hotController?.abort();loadedWatch?.();loadedWatch=null;
    ++onboardingWaveEpoch;switching=true;activeLibrary=null;
    stopReference();
    const rnlSource=buildImportedRnlSource(payload);
    const supportFiles=payload.supportFiles||{};
    const supportCount=Object.keys(supportFiles).length;
    const displayLabel=payload.origin==='ssh'
      ? `SSH · ${payload.sshTarget} / ${payload.fileName}`
      : `本地 · ${payload.projectName||payload.fileName}`;
    const projectBadge=payload.origin==='ssh'?`SSH · ${payload.sshTarget}`:`本地 · ${payload.projectName||payload.fileName}`;
    if(isVerilogAFile(payload.fileName)){
      importedProject={
        origin:payload.origin||'local',
        name:payload.projectName||payload.fileName,
        fileName:payload.fileName,
        label:displayLabel,
        sshTarget:payload.sshTarget||null,
        remotePath:payload.remotePath||null,
        supportCount,
        supportFiles,
        rnlSnapshot:rnlSource.snapshot,
        text:payload.text,
      };
      syncAvailableVerilogA();
      await verilogaPanel.openModel({
        path:payload.remotePath||payload.entryPath||payload.fileName,
        text:payload.text,
        origin:payload.origin==='ssh'?`SSH · ${payload.sshTarget||''}`:'本地导入',
      },{reveal:true});
      switching=false;
      welcomeGuide?.setStep?.(3);
      welcomeGuide?.update();
      ui.notify(`已在 Verilog-A 代码面板打开「${payload.fileName}」。`);
      return true;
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

      // Automatically solve & draw plain netlists via official RNL 0.5.7 WASM Solver.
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
        rnlSnapshot:activeSource.snapshot,
        text:activeText,
      };
      saveImportedSnapshot(importedProject);
      syncAvailableVerilogA();
      verilogaJump?.clear();
      schematicSidebar?.refresh();
      schematicEditor?.resetBaselines();
      importedLayoutActions?.update();
      context={...context,loading:false,loadState:errors.length?'error':'ready',file:{...context.file,currentTextSha256:textHash}};emit();
      fit();ui.slots.schematic?.setVisible(true);
      const depNote=importedProject.supportCount?`（含 ${importedProject.supportCount} 个依赖文件）`:'';
      const rnlNote=payload.rnlApplied&&payload.rnlStats
        ? ` · 已保留 Virtuoso 原图坐标（${payload.rnlStats.cells||1} 级 / ${payload.rnlStats.placed||0} 器件 / ${payload.rnlStats.wires||0} 连线，免 Agent）`
        : resolved.autoLayoutApplied&&resolved.autoLayoutStats
          ? ` · RNL Solver 已自动绘图（${resolved.autoLayoutStats.placedInstances}/${resolved.autoLayoutStats.instances} 器件，${resolved.durationMs}ms）`
          : resolved.error
            ? ` · 自动布局未完成（可点击「✨ Agent 优化绘图」）`
            : '';
      $('studio-native-note').textContent=`${displayLabel}${depNote}${rnlNote} · ${errors.length?errors.length+' 项 RNL 诊断':'可直接编辑、保存坐标或运行仿真'}`;
      simulationPage='spiceowl';renderSimulationPage();
      welcomeGuide?.setStep?.(3);
      if(host.onboarding.getState().connected){
        try{
          const netArgs=importedProject.supportCount
            ? {file_name:payload.fileName,text:activeText,mode:'agent-tb',support_files:activeSupport}
            : {file_name:payload.fileName,text:activeText,mode:'agent-tb'};
          try{await host.onboarding.inspectNetlist(netArgs);}
          catch(firstErr){
            if(importedProject.supportCount)throw firstErr;
            await host.onboarding.inspectNetlist({file_name:payload.fileName,text:activeText});
          }
          await host.onboardingSync.refresh().catch(()=>{});
          const aiSynced=await remoteAI?.syncOnboardingProject?.().catch(()=>false);
          ui.notify(`已导入「${payload.fileName}」${depNote}${rnlNote}，已同步到${aiSynced?' AI 对话与':''}本机工作会话。`);
        }catch(syncErr){
          ui.notify(`原理图已打开「${payload.fileName}」${rnlNote}，同步仿真会话提示：${syncErr?.message||syncErr}`,{kind:'warning'});
        }
      }else{
        ui.notify(`已在画布打开「${payload.fileName}」${depNote}${rnlNote}；可随时导出带坐标 .scs，连接本机后可存入电路库或请 Agent 优化。`);
      }
      if(resolved.error)ui.notify(`RNL Solver 未完成自动布局（${resolved.error}），可点击画布上方「✨ Agent 优化绘图」让 Agent 协助绘制。`,{kind:'warning'});
      if(errors.length)ui.notify('原理图存在 '+errors.length+' 项 RNL 诊断；请查看左侧「问题」。',{kind:'warning'});
      welcomeGuide?.update();
      return true;
    }catch(error){
      context={...context,loading:false,loadState:'error'};emit();
      $('studio-native-note').textContent='导入网表加载失败 · '+payload.fileName;
      throw error;
    }finally{
      switching=false;ui.setNativeState({loading:false,hidden:false});
    }
  }
  async function openLibrary(value){
    if(switching)return false;
    if(!await confirmLeave('打开公开库视图'))return false;
    hotController?.abort();loadedWatch?.();loadedWatch=null;
    const canonicalView=value.view?.backingViewId?(value.cell.views.find(v=>v.id===value.view.backingViewId)||value.view):value.view;
    ++onboardingWaveEpoch;switching=true;activeLibrary={...value,view:canonicalView};importedProject=null;versionSelection={...value,view:canonicalView};stopReference();libraryInformation(value);
    const viewLabel=formatViewLabel(value.view),libLabel=formatLibraryName(value.library);
    $('studio-project').replaceChildren(new Option(libLabel,value.library.id));$('studio-entry').replaceChildren(new Option(value.cell.name+' / '+viewLabel,value.view.entry));$('studio-run').replaceChildren(new Option('未关联仿真运行',''));
    context={project:{id:(value.origin==='working'?'local-library:':'public-library:')+value.library.id+':'+value.cell.id,sourceCommit:value.origin==='working'?value.base_commit:null,libraryId:value.library.id,cellId:value.cell.id},run:null,selection:null,loading:true,loadState:'loading',file:{path:value.bundle.source.path,currentTextSha256:null,dirty:false},geometry:{bundleCommit:null,manifestSha256:null,sourceMatch:null,state:'snapshot'}};emit();
    ui.setNativeState({loading:true,hidden:false});$('studio-native-note').textContent='读取公开库视图…';
    try{
      const opened=await openSource(value.bundle.source,false,undefined,false,null,null,true);
      if(!opened||!doc||doc.path!==value.bundle.source.path||doc.failed)throw Error('库视图未能完成加载；请查看 RNL 诊断。');
      if(value.view.level!==undefined&&doc.levels?.length){const level=value.view.level==='@top'?0:doc.levels.findIndex(l=>l.title===value.view.level);if(level<0)throw Error('清单指定的原生层级不存在：'+value.view.level);await enterRoot(level,{here:true,newWindow:false});}
      const errors=doc.diagnostics.filter(d=>d.severity==='error');
      context={...context,loading:false,loadState:errors.length?'error':'ready',file:{...context.file,currentTextSha256:await sha256(value.bundle.text)}};emit();
      fit();ui.slots.schematic?.setVisible(true);
      if(value.view?.virtualSymbol){setSidebar(true);setPane('symbol');}
      else if(!doc.levels?.length&&value.view?.entry?.endsWith('.rnl')){setSidebar(true);setPane('netlist');}
      syncAvailableVerilogA();verilogaJump?.clear();schematicSidebar?.refresh();schematicEditor?.resetBaselines();importedLayoutActions?.update();
      if(!libraryManager.getLibraries().length)void libraryManager.ensureLoaded().then(syncAvailableVerilogA).catch(()=>{});
      $('studio-native-note').textContent=[formatLibraryName(value.library),value.cell.name,viewLabel].join(' / ')+(value.origin==='working'?' · 本机快照 · ':' · 公开文件 · ')+(errors.length?errors.length+' 项 RNL 诊断':'未关联仿真');
      if(errors.length)ui.notify('原理图已打开，存在 '+errors.length+' 项 RNL 诊断；请查看 Problems。',{kind:'warning'});
      watchLoadedLibrary();
      if(remoteAI?.getConnectionState?.().connected&&value.library?.id){
        void remoteAI.syncProjectFromCanvas?.(value.library.id).catch(()=>{});
      }
      return true;
    }catch(error){context={...context,loading:false,loadState:'error'};emit();$('studio-native-note').textContent='库视图加载失败 · '+value.cell.name+' · 未关联仿真';throw error;}
    finally{switching=false;ui.setNativeState({loading:false,hidden:false});}
  }
  async function openReference(){
    if(switching)return false;
    if(!await confirmLeave('返回 5T-OTA 示例电路'))return false;
    hotController?.abort();loadedWatch?.();loadedWatch=null;
    ++onboardingWaveEpoch;switching=true;stopReference();context={...context,run:null,selection:null,loading:true};emit();ui.setNativeState({loading:true,hidden:false});
    try{
      const opened=await openSource(referenceSource(source),false,undefined,false,null,null,true);
      if(!opened||!doc||doc.failed||doc.diagnostics.some(d=>d.severity==='error'))throw Error('5T-OTA schematic failed to compile');
      activeLibrary=null;importedProject=null;context={project:{id:'five-t-ota',sourceCommit:null},run:{runId:RUN},selection:null,loading:false,loadState:'ready',file:{path:PATH,currentTextSha256:hash,dirty:false},geometry:{bundleCommit:null,manifestSha256:hash,sourceMatch:true,state:'ready'}};
      $('studio-project').replaceChildren(new Option('5T-OTA · 五管跨导运放','five-t-ota'));$('studio-entry').replaceChildren(new Option('RNL 原理图 (0.18µm BSIM3)','five-t-ota'));$('studio-run').replaceChildren(new Option('ngspice-47 · v2 优化版',RUN));
      $('studio-native-note').textContent='5T-OTA 五管跨导运放 · 对称 RNL 原理图 · ngspice-47 实跑验证 (AC/TRAN/DC/Noise)';switching=false;simulationPage='spiceowl';renderSimulationPage();emit();if(ui.slots.waveforms.isVisible())await mountReferenceWaves();fit();ui.slots.schematic?.setVisible(true);syncAvailableVerilogA();verilogaJump?.clear();schematicSidebar?.refresh();schematicEditor?.resetBaselines();importedLayoutActions?.update();return true;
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
    const library=catalog.libraries.find(item=>item.id==='basics'),cell=library?.cells.find(item=>item.id==='rc-smoke'),view=cell?.views.find(item=>item.id==='netlist');
    if(library&&cell&&view){versionSelection={library,cell,view};emit();}
  }
  async function loadWorkingBundle(value,{signal}={}){
    const prefix=new URL('../library-files/',import.meta.url),client=createLibraryClient({baseURL:prefix,fetcher:async url=>{
      if(signal?.aborted)throw Error('源同步已取消。');
      const requested=new URL(url);if(requested.origin!==prefix.origin||!requested.pathname.startsWith(prefix.pathname))throw Error('本机文件请求越界。');
      const path=decodeURIComponent(requested.pathname.slice(prefix.pathname.length));if(!value.view.files.includes(path))throw Error('文件不在当前视图清单内。');
      const file=await host.libraryBridge.request('read_file',{library_id:value.library.id,cell_id:value.cell.id,path});
      if(file.path!==path||typeof(file.text??file.content)!=='string')throw Error('节点返回的原理图文件身份无效。');
      return new Response(file.text??file.content,{status:200,headers:{'Content-Type':'text/plain;charset=utf-8'}});
    }});
    return client.loadView(value.view,{signal});
  }
  async function openWorkingLibrary(description){
    const selected=versionSelection;if(!selected||description.library_id!==selected.library.id||description.cell_id!==selected.cell.id)throw Error('当前电路单元已变化，请重新读取本机版本。');
    const view=selected.view.kind==='rnl'?selected.view:selected.cell.views.find(item=>item.kind==='rnl');if(!view)throw Error('此单元没有可打开的 RNL 原理图视图。');
    if(activeLibrary?.library.id===selected.library.id&&activeLibrary?.cell.id===selected.cell.id&&activeLibrary.view.entry===view.entry)return refreshLoadedLibrary();
    const value={...selected,view},bundle=await loadWorkingBundle(value);if(versionSelection!==selected)throw Error('读取期间电路单元已变化，未打开旧快照。');
    await openLibrary({...value,bundle,origin:'working',base_commit:description.base_commit});
  }
  function sourceSyncNote(text){$('studio-native-note').textContent=text;if(text!==hotNotice){hotNotice=text;ui.notify(text,{kind:'warning'});}}
  function watchLoadedLibrary(){
    loadedWatch?.();loadedWatch=null;if(!activeLibrary)return;
    const value=activeLibrary;
    loadedWatch=host.libraryBridge.watchCell({library_id:value.library.id,cell_id:value.cell.id},{isVisible:()=>!!activeLibrary&&activeLibrary.library.id===value.library.id&&activeLibrary.cell.id===value.cell.id&&(ui.slots.schematic?.isVisible?.()??true),
      onCurrent(_state,{initial,changed}){if(initial||changed||hotDeferred)void refreshLoadedLibrary();},onError(error){sourceSyncNote('本机同步暂不可用：'+error.message+'；保留当前画布。');}});
  }
  async function refreshLoadedLibrary(){
    if(hotTask){hotQueued=true;return hotTask;}
    if(!activeLibrary||!host.libraryBridge.getState().connected)return false;if(switching||isLoading()){hotDeferred=true;return false;}
    if(dirtyPaths().length||unappliedPaths().length||previewing()||schematicEditor?.isDirty?.()){hotDeferred=true;sourceSyncNote('画布有未保存修改或布局预览，自动同步已暂缓。');return false;}
    const value=activeLibrary,revision=host.libraryBridge.getState().revision,controller=new AbortController();hotController=controller;hotQueued=false;hotDeferred=false;
    const scope={library_id:value.library.id,cell_id:value.cell.id},stillCurrent=()=>!controller.signal.aborted&&activeLibrary===value&&!switching&&host.libraryBridge.getState().revision===revision&&host.libraryBridge.getState().connected;
    hotTask=(async()=>{let candidate;
      try{
        const before=await host.libraryBridge.request('current',scope),bundle=await loadWorkingBundle(value,{signal:controller.signal}),after=await host.libraryBridge.request('current',scope);
        if(!stillCurrent())return false;
        if((before.fingerprint||before.revision)&&(before.fingerprint||before.revision)!==(after.fingerprint||after.revision)){hotQueued=true;return false;}
        const prior=value.bundle.source.snapshot||{},next=bundle.source.snapshot||{};
        if(bundle.paths.length===value.bundle.paths.length&&bundle.paths.every(path=>prior['/'+path]===next['/'+path]))return true;
        context={...context,run:null,selection:null,geometry:{...context.geometry,sourceMatch:false,state:'stale'}};stopReference();emit();
        const textHash=await sha256(bundle.text);candidate=await shell.build(bundle.source,undefined,undefined,undefined,controller.signal);
        if(!stillCurrent())return false;
        const errors=candidate?.diagnostics?.filter(item=>item.severity==='error')||[];
        const expected=value.view.level==='@top'?0:candidate?.levels?.findIndex(level=>level.title===value.view.level);
        if(!candidate||candidate.failed||errors.length||(value.view.level!==undefined&&expected<0))throw Error(errors[0]?.message||'新的原理图未通过解析。');
        resetBuffers(candidate);showBuilt(candidate,true);adoptSource(bundle.source);
        activeLibrary={...value,bundle,origin:'working',base_commit:after.base_commit};
        if(versionSelection?.library.id===value.library.id&&versionSelection?.cell.id===value.cell.id&&versionSelection?.view.id===value.view.id)versionSelection=activeLibrary;
        context={...context,project:{...context.project,id:'local-library:'+value.library.id+':'+value.cell.id,sourceCommit:after.base_commit},run:null,selection:null,loading:false,loadState:'ready',file:{...context.file,currentTextSha256:textHash,dirty:false},geometry:{bundleCommit:null,manifestSha256:null,sourceMatch:true,state:'snapshot'}};
        libraryInformation(activeLibrary);emit();schematicSidebar?.refresh();hotNotice='';$('studio-native-note').textContent=value.library.name+' / '+value.cell.name+' · 已同步本机原理图 · 未关联仿真';
        await sourceOpened(bundle.source,candidate,false);return true;
      }catch(error){if(!controller.signal.aborted){sourceSyncNote('源码已变化，画布保留最后可读版本：'+(error.message||String(error)));}return false;}
      finally{if(candidate)shell.discardBuild?.(candidate);hotController=null;}
    })();
    try{return await hotTask;}finally{hotTask=null;if(hotQueued){hotQueued=false;setTimeout(()=>void refreshLoadedLibrary(),2500);}}
  }
  host.libraryBridge.subscribeMutation(event=>{if(activeLibrary?.library.id===event.args.library_id&&activeLibrary?.cell.id===event.args.cell_id)void refreshLoadedLibrary();});
  host.libraryBridge.subscribe(state=>{if(!state.connected)hotController?.abort();});
  window.addEventListener('viewer-navigate',()=>{
    if(switching||!doc||doc.path===PATH)return;
    // Descending/ascending subcircuits inside the already-open library or imported project
    // stays in the same document and must not discard library context or overwrite project state.
    if(activeLibrary&&doc.path===activeLibrary.bundle?.source?.path)return;
    if(importedProject&&doc.path===context.file?.path)return;
    const openedDoc=doc,snapshot=host.getOnboardingSource();hotController?.abort();loadedWatch?.();loadedWatch=null;activeLibrary=null;
    ++onboardingWaveEpoch;stopReference();renderCircuitSummary();schematicSidebar?.refresh();
    context={project:{id:'imported-netlist',sourceCommit:null},run:null,selection:null,loading:false,loadState:'ready',
      file:{path:openedDoc.path,currentTextSha256:null,dirty:false},geometry:{bundleCommit:null,manifestSha256:null,sourceMatch:null,state:'snapshot'}};
    $('studio-project').replaceChildren(new Option('已导入网表','imported-netlist'));$('studio-entry').replaceChildren(new Option(openedDoc.name||openedDoc.path,openedDoc.path));$('studio-run').replaceChildren(new Option('未关联仿真运行',''));
    $('studio-native-note').textContent='已导入网表 · 在 Simulation 配置服务器与 PDK';emit();void showEnvironment().catch(panelError);
    if(snapshot)void sha256(snapshot.text).then(hash=>{if(doc===openedDoc&&context.file?.path===openedDoc.path){context={...context,file:{...context.file,currentTextSha256:hash}};emit();}});
  });
  const aiLoader=whenVisible(ui.slots.ai,async()=>{
    const module=await import('../remote/panel.js');
    const handle=module.mountRemoteNode(host);
    remoteAI=handle;
    handle.subscribeConnection(()=>{
      const connected=host.onboarding.getState().connected||host.libraryBridge.getState().connected||Boolean(handle.getConnectionState().connected);
      $('studio-identity').textContent=connected?'本机已连接':'网页模式';
      workspaceHub?.update();welcomeGuide?.update();
    });
    if(pairedFromOnboarding)void handle.adoptClient(pairedFromOnboarding.client,pairedFromOnboarding.info,{local:pairedFromOnboarding.local});
    workspaceHub?.update();welcomeGuide?.update();
    return handle;
  },{onError:panelError});agentAssistance.setLoader(()=>aiLoader.ensure());
  host.getSpiceOwlCircuit=buildSpiceOwlCircuit;
  const activeNodeClient=()=>remoteAI?.getClient?.()||pairedFromOnboarding?.client||null;
  const readHubStatus=()=>{
    const so=host.spiceowlConnector.getState();
    const ob=host.onboarding.getState(),aiState=remoteAI?.getConnectionState?.()||{};
    const lib=host.libraryBridge.getState();
    const detail=so.connected
      ? `已复用 SpiceOwl Connector：${so.baseUrl}${so.version?` (v${so.version})`:''}`
      : (ob.endpoint?'连接器地址：'+ob.endpoint:'');
    return {
      ai:Boolean(so.connected||aiState.connected),
      simulation:Boolean(so.connected||ob.connected),
      library:Boolean(lib.connected),
      connecting:Boolean(so.connecting||ob.connecting||aiState.connecting),
      hasLegacyNode:Boolean(activeNodeClient()),
      detail,
    };
  };
  const subscribeHub=fn=>{const off0=host.spiceowlConnector.subscribe(fn),off1=host.onboarding.subscribe(fn),off2=host.libraryBridge.subscribe(fn),off3=contextAdapter.subscribe(fn);return()=>{off0?.();off1?.();off2?.();off3?.();};};
  const onSpiceOwlPaired=client=>{
    $('studio-identity').textContent='本机已连接';
    ui.notify(`已复用本机 SpiceOwl Connector（${client.baseUrl}），仿真、SSH 导入与 AI Agent 已就绪。`);
    const activeCircuit=buildSpiceOwlCircuit();
    if(activeCircuit?.entryPayload){
      void host.spiceowl.syncCircuit(activeCircuit.entryPayload).catch(()=>{});
    }
    void aiLoader.ensure().catch(()=>{});
    workspaceHub?.update();welcomeGuide?.update();
  };
  const connectDirect=async(opts={})=>{
    if(opts?.preferredKind==='legacy'){
      return remoteAI
        ? remoteAI.connectLocal()
        : host.onboarding.connect().then(()=>{void aiLoader.ensure();}).catch(e=>{
            const msg=String(e?.message||e||'');
            if(/未检测到本机连接助手/.test(msg))workspaceHub?.open({feature:'连接本机连接器'});
            ui.notify(msg,{kind:'error'});
          });
    }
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
  const agentConnections=mountAgentConnections({
    registerCommand:host.registerCommand,
    gateway:{
      request:async(path,options)=>{
        const client=activeNodeClient();
        if(!client)throw Error('请先连接本机连接器后再配置 Agent / MCP。');
        return client.request(path,options);
      },
    },
  },{
    onAgentChanged:()=>{
      void remoteAI?.refreshAccount?.().catch(()=>{});
      workspaceHub?.update();
    },
  });
  window.addEventListener('pagehide',()=>agentConnections.destroy(),{once:true});
  host.openAgentConnections=()=>{
    if(host.spiceowlConnector.getState().connected&&!activeNodeClient()){
      ui.slots.ai.setVisible(true);
      void aiLoader.ensure();
      return;
    }
    if(!activeNodeClient()){
      workspaceHub?.requireConnector('配置本机 AI Agent（Codex / Claude / Gemini / OpenCode）与持久化 MCP');
      return;
    }
    agentConnections.show();
  };
  workspaceHub=mountWorkspaceHub({
    toolbar:$('studio-toolbar'),
    mode:'demo',
    spiceowlConnector:host.spiceowlConnector,
    getStatus:readHubStatus,
    subscribe:subscribeHub,
    onConnect:connectDirect,
    onDisconnect:()=>{host.spiceowlConnector.disconnect();remoteAI?.disconnect?.();host.onboarding.disconnect();$('studio-identity').textContent='网页模式';},
    onOpenConnections:host.openAgentConnections,
    onOpenAI:()=>{ui.slots.ai.setVisible(true);void aiLoader.ensure();},
    onOpenSimulation:()=>{showSpiceOwl();},
  });
  importedLayoutActions=mountImportedLayoutActions({
    getImported:()=>importedProject,
    getCurrentText:()=>host.getOnboardingSource()?.text||importedProject?.text||'',
    libraryBridge:host.libraryBridge,
    getLibraries:()=>libraryManager?.getLibraries?.()||[],
    notify:ui.notify,
    onRelayout:async({layout})=>{
      if(!importedProject)return;
      const curText=host.getOnboardingSource()?.text||importedProject.text||'';
      $('studio-native-note').textContent=`正在使用 RNL Solver (${layout}) 重新自动布局与布线…`;
      const solved=await autoLayoutNetlist({
        entryPath:importedProject.fileName,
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
        entryPath:importedProject.fileName,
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
        rnlSnapshot:nextSrc.snapshot,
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
      if(host.onboarding.getState().connected){
        void host.onboarding.inspectNetlist({
          file_name:importedProject.fileName,
          text:solved.text,
          mode:'agent-tb',
          ...(importedProject.supportCount?{support_files:importedProject.supportFiles}:{}),
        }).catch(()=>{});
      }
    },
    onAskAgent:async({prompt,imported})=>{
      if(!host.spiceowlConnector.getState().connected&&!activeNodeClient()){
        workspaceHub?.requireConnector('调用本机 AI Agent 优化当前原理图 RNL 布局');
        return;
      }
      ui.slots.ai.setVisible(true);
      await aiLoader.ensure();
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
  const unifiedSshOnboarding={
    listSshAliases:()=>host.spiceowlConnector.getState().connected?host.spiceowlConnector.listSshAliases():host.onboarding.listSshAliases(),
    openSshSetup:opts=>host.spiceowlConnector.getState().connected?host.spiceowlConnector.openSshSetup(opts):host.onboarding.openSshSetup(opts),
    browseRemoteNetlists:args=>host.spiceowlConnector.getState().connected?host.spiceowlConnector.browseRemoteNetlists(args):host.onboarding.browseRemoteNetlists(args),
    importRemoteNetlist:args=>host.spiceowlConnector.getState().connected?host.spiceowlConnector.importRemoteNetlist(args):host.onboarding.importRemoteNetlist(args),
    exportRemoteSchematic:args=>host.spiceowlConnector.getState().connected?host.spiceowlConnector.exportRemoteSchematic(args):host.onboarding.exportRemoteSchematic(args),
  };
  projectImporter=createProjectImporter({
    doc:document,
    onboarding:unifiedSshOnboarding,
    getConnected:()=>Boolean(host.spiceowlConnector.getState().connected||host.onboarding.getState().connected),
    subscribe:subscribeHub,
    onConnect:connectDirect,
    onOpenHub:()=>workspaceHub?.open({feature:'从 SSH 服务器浏览并导入网表'}),
    onImport:importNetlistProject,
    getSavedSnapshot:loadImportedSnapshot,
    notify:ui.notify,
  });
  host.openProjectImport=(tab='local')=>projectImporter.open(tab);
  welcomeGuide=mountWelcomeGuide({
    toolbar:$('studio-toolbar'),
    anchor:document.getElementById('studio-dockview')||document.getElementById('studio-workspace')||$('studio-toolbar').nextElementSibling,
    getStatus:readHubStatus,
    subscribe:subscribeHub,
    getCurrentProject:()=>importedProject?{origin:importedProject.origin,name:importedProject.name,label:importedProject.label}:activeLibrary?{libraryId:activeLibrary.library.id,cellId:activeLibrary.cell.id,label:activeLibrary.library.name}:{libraryId:'basics',cellId:'five-t-ota',label:'5T-OTA · 五管跨导运放'},
    onConnect:connectDirect,
    onOpenProject:item=>host.openProjectCanvas(item),
    onImportLocal:()=>projectImporter.openLocal(),
    onImportSsh:()=>projectImporter.openSsh(),
    onBrowseProjects:()=>libraryManager.show(),
    onOpenAI:()=>{ui.slots.ai.setVisible(true);void aiLoader.ensure();},
    onOpenSimulation:()=>{showSpiceOwl();},
    onOpenHub:()=>workspaceHub?.open(),
  });
  host.requireLocalConnector=feature=>workspaceHub?.requireConnector(feature);
  const versionLoader=whenVisible(ui.slots.versions,async()=>{const {mountLibraryVersions}=await import('../library/versions.js');libraryVersions=mountLibraryVersions({element:ui.slots.versions.element,getSelection:libraryVersionSelection,subscribeSelection:fn=>contextAdapter.subscribe(fn),bridge:host.libraryBridge,notify:ui.notify,onBrowse:()=>libraryManager.show(),onOpenWorking:openWorkingLibrary,deferLoad:true,onActivate:ensureVersionSelection});return libraryVersions;},{onError:panelError});
  setPane('files');setBackground('light',{persist:false});
  await openSource(referenceSource(source),false);
  if(!doc||doc.failed||doc.diagnostics.some(d=>d.severity==='error'))throw Error('5T-OTA schematic failed to compile');
  fit();schematicSidebar?.refresh();schematicEditor?.resetBaselines();ui.setNativeState({loading:false,hidden:false});$('studio-native-note').textContent='5T-OTA 五管跨导运放 · 对称 RNL 原理图 · ngspice-47 实跑验证 (AC/TRAN/DC/Noise)';
  document.body.dataset.studioState='ready';
  if(loadSpiceOwlSession(window.sessionStorage)){
    void host.spiceowlConnector.tryRestoreSession().then(restored=>{
      if(restored){
        $('studio-identity').textContent='本机已连接';
        void aiLoader.ensure().catch(()=>{});
        workspaceHub?.update();welcomeGuide?.update();
      }
    }).catch(()=>{});
  }else if(loadSessionGrant(window.sessionStorage)){
    void aiLoader.ensure().then(handle=>handle?.tryResumeSession?.()).catch(()=>{});
  }
  ui.notify('5T-OTA 参考工程已就绪（ngspice-47 实跑 AC/TRAN/DC/CMRR/PSRR/Noise）；点击底栏可回放协同步骤。');
  // Auto-show two voltage references after the shared catalog has loaded.
  function showReferenceTraces(){
    referenceObserver?.disconnect();
    const ready=()=>{if(!referenceActive()||onboardingWaves)return true;const buttons=ui.slots.waveforms.element.querySelectorAll('[data-signal-id]');if(buttons.length>=2){buttons[0].click();buttons[1].click();return true;}return false;};
    if(!ready()){const observer=new MutationObserver(()=>{if(ready())observer.disconnect();});referenceObserver=observer;observer.observe(ui.slots.waveforms.element,{subtree:true,childList:true});setTimeout(()=>observer.disconnect(),10000);}
  }
  showReferenceTraces();
  window.CircuitGitDemo=Object.freeze({getContext:contextAdapter.getContext,get reference(){return referenceActive();},getLibrarySelection:()=>activeLibrary?{library:activeLibrary.library.id,cell:activeLibrary.cell.id,view:activeLibrary.view.id,files:[...activeLibrary.bundle.paths]}:null});
  return host;
}
