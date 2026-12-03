import {mountWaveformPanel} from '../../../../modules/waveforms/panel.js';
import {observePanelDensity} from '../../../../modules/workspace/panel-density.js';
import {createDcAnnotateControl,createDcAnnotationConfig} from '../../../../modules/waveforms/dc-annotation.js';
import {waveformAPI} from '../../waveforms/api.js';

const THEME_KEY='chipdock.waveform.theme';

export function projectRuns(jobs,projectId){return jobs.filter(job=>(job.associated_project_id||job.project_id)===projectId);}

function readSavedTheme(){
  if(typeof document!=='undefined'&&document.body?.dataset?.background==='dark')return 'dark';
  try{return localStorage.getItem(THEME_KEY)==='dark'?'dark':'light';}catch{return 'light';}
}

export function mount(host,{api=waveformAPI(),labels={}}={}){
  const slot=host.slots.waveforms,root=slot.element;
  const css=document.createElement('link');css.rel='stylesheet';css.href=new URL('../../waveforms/panel.css',import.meta.url);document.head.append(css);
  let mode='none';
  const panel=mountWaveformPanel(root,{contextAdapter:host.context,api,labels,followSelection:false,manualSignals:true,initialTheme:readSavedTheme(),
    probeAllowed:ctx=>slot.isVisible()&&(ctx?.directProbe===true||(mode!=='none'&&(mode==='voltage'?ctx?.selection?.kind==='net':['instance','terminal'].includes(ctx?.selection?.kind))))});
  root.classList.add('wf-minimal');
  const $=selector=>root.querySelector(selector),plot=$('.wf-plot'),body=$('.wf-body'),aside=body.querySelector('aside'),chart=plot.parentElement;
  const legend=$('.wf-legend');
  const storage=document.createElement('div');storage.hidden=true;storage.className='wf-hidden-controls';root.append(storage);
  const listeners=[],dialogs=[];
  const on=(node,event,fn,options)=>{node.addEventListener(event,fn,options);listeners.push(()=>node.removeEventListener(event,fn,options));};
  function dialog(title,kind){
    const d=document.createElement('dialog');d.className='wf-dialog wf-dialog-'+kind;d.setAttribute('aria-label',title);
    const head=document.createElement('header'),label=document.createElement('strong'),close=document.createElement('button');label.textContent=title;close.textContent='×';close.type='button';close.setAttribute('aria-label','关闭'+title);close.onclick=()=>d.close();head.append(label,close);d.append(head);root.append(d);dialogs.push(d);
    d.addEventListener('close',()=>plot.focus({preventScroll:true}));d.addEventListener('keydown',e=>e.stopPropagation());return d;
  }

  const catalogNodes=[...aside.children];
  const detailNodes=['.wf-provenance','.wf-banner','.wf-cursors','.wf-data-note','.wf-status','.wf-choices','.wf-proposal'].map(s=>$(s)).filter(Boolean);
  const toolbarNodes=[...chart.querySelectorAll('.wf-toolbar')];

  const signals=dialog('添加信号','signals');
  const details=dialog('波形测量与数据','details');
  const runs=dialog('打开已有运行','runs');
  const runSelect=document.createElement('select');runSelect.className='wf-run-picker';runSelect.size=8;runSelect.setAttribute('aria-label','当前项目的已有运行');
  const runInfo=document.createElement('p');runInfo.setAttribute('role','status');
  const runActions=document.createElement('div');runActions.className='wf-run-actions';
  const refresh=document.createElement('button');refresh.type='button';refresh.textContent='刷新列表';
  const open=document.createElement('button');open.type='button';open.textContent='打开';
  runActions.append(refresh,open);runs.append(runInfo,runSelect,runActions);
  let runRequest=0,opening=false;
  async function listRuns(){
    const ticket=++runRequest,project=host.context.getContext()?.project?.id;
    runInfo.textContent='读取已有运行…';runSelect.disabled=open.disabled=refresh.disabled=true;
    try{await host.refresh({runs:true});if(ticket!==runRequest||project!==host.context.getContext()?.project?.id)return;
      const jobs=projectRuns(host.getRuns(),project),current=host.context.getContext()?.run?.runId;
      runSelect.replaceChildren(...jobs.map(job=>{const id=job.run_id||job.job_id||job.id;return new Option(`${job.configuration||job.configuration_id||'运行'} · ${id} · ${job.state||'已有记录'}`,id);}));
      runSelect.value=jobs.some(job=>(job.run_id||job.job_id||job.id)===current)?current:'';
      runInfo.textContent=jobs.length?`${project} · ${jobs.length} 个已有运行`:'当前项目还没有运行记录。';
    }catch(error){runInfo.textContent='读取失败：'+error.message;runSelect.replaceChildren();}
    finally{if(ticket===runRequest){runSelect.disabled=refresh.disabled=false;open.disabled=!runSelect.value;}}
  }
  async function openRun(){
    if(opening||!runSelect.value)return;opening=true;open.disabled=refresh.disabled=runSelect.disabled=true;
    try{const id=runSelect.value;await host.selectRun(id);if(lastRun!==id){lastRun=id;runLoading=panel.setRun(id);}await runLoading;
      if(host.context.getContext()?.run?.runId!==id)throw Error('运行选择已变化，请重新打开。');
      if(runs.open)runs.close();plot.focus();const addAll=$('[data-action=add-all]');if(!addAll.disabled)addAll.click();
    }catch(error){runInfo.textContent=error.message;}finally{opening=false;open.disabled=!runSelect.value;refresh.disabled=runSelect.disabled=false;}
  }
  refresh.onclick=()=>void listRuns();open.onclick=()=>void openRun();runSelect.onchange=()=>{open.disabled=!runSelect.value;};runSelect.ondblclick=()=>void openRun();
  on(runSelect,'keydown',event=>{if(event.key==='Enter'){event.preventDefault();void openRun();}});

  const runButton=document.createElement('button');runButton.type='button';runButton.className='wf-open-run';runButton.textContent='运行…';runButton.title='打开已有运行 (O)';runButton.onclick=()=>{show(runs);void listRuns();};
  const add=document.createElement('button');add.type='button';add.className='wf-add-signals';add.textContent='+ 信号';add.title='添加信号 (L)';add.onclick=()=>show(signals);

  // Top header bar: compact mode embeds trace chips inline; expanded mode moves trace/catalog into sidebar.
  const quickBar=document.createElement('div');quickBar.className='wf-quick-bar';quickBar.setAttribute('aria-label','波形快捷工具');
  const quickTraces=document.createElement('div');quickTraces.className='wf-quick-traces';
  const quickActions=document.createElement('div');quickActions.className='wf-quick-actions';
  const qBtn=(label,title,fn)=>{const b=document.createElement('button');b.type='button';b.textContent=label;b.title=title;b.onclick=fn;quickActions.append(b);return b;};
  const toggleProbe=kind=>{
    if(mode===kind){try{window.viewer?.command?.('plot.exit');}catch{}return;}
    try{window.viewer?.command?.('plot.'+kind);}catch(err){host.notify?.(err.message||String(err),{kind:'warning'});}
  };
  const vProbeBtn=qBtn('电压','点击原理图节点添加电压波形（Esc 退出）',()=>toggleProbe('voltage'));
  const iProbeBtn=qBtn('电流','点击原理图器件添加电流波形（Esc 退出）',()=>toggleProbe('current'));
  let dcData=null;
  let dcConfig=host.getSchematicDcState?.()?.config||createDcAnnotationConfig('compact');
  const dcCtrl=createDcAnnotateControl(root.ownerDocument,{
    hasData:false,
    config:dcConfig,
    onChange(next){
      dcConfig=next;
      host.setSchematicDcAnnotation?.(dcData,dcConfig);
    },
  });
  quickActions.append(dcCtrl.element);
  qBtn('适配','适配全部时间范围 (F)',()=>$('[data-action="fit"]')?.click());
  const measureBtn=qBtn('测量','查看游标测量与数据详情 (M)',()=>show(details));
  const themeBtn=qBtn('','切换浅色 / 深色示波器背景',()=>{
    const next=panel.getTheme()==='dark'?'light':'dark';
    panel.setTheme(next);
    try{localStorage.setItem(THEME_KEY,next);}catch{}
    syncThemeButton();
  });
  const helpBtn=qBtn('?','查看波形快捷键 (?)',()=>show(help));
  helpBtn.className='wf-icon-btn';
  const syncThemeButton=()=>{
    const dark=panel.getTheme()==='dark';
    themeBtn.textContent=dark?'☀':'☾';
    themeBtn.title=dark?'切换为浅色仪器画布':'切换为深色示波器画布';
    themeBtn.setAttribute('aria-label',themeBtn.title);
  };
  syncThemeButton();
  let bodyThemeObserver=null;
  if(typeof MutationObserver==='function'&&document.body){
    bodyThemeObserver=new MutationObserver(()=>{
      const next=document.body.dataset.background==='dark'?'dark':'light';
      panel.setTheme(next);
      syncThemeButton();
    });
    bodyThemeObserver.observe(document.body,{attributes:true,attributeFilter:['data-background']});
  }
  const syncProbeButtons=()=>{vProbeBtn.classList.toggle('is-active',mode==='voltage');vProbeBtn.setAttribute('aria-pressed',String(mode==='voltage'));iProbeBtn.classList.toggle('is-active',mode==='current');iProbeBtn.setAttribute('aria-pressed',String(mode==='current'));};
  syncProbeButtons();
  quickBar.append(quickTraces,quickActions);

  // Expanded workstation slots (hidden cleanly in compact mode)
  const expandedTools=document.createElement('div');expandedTools.className='wf-expanded-tools';expandedTools.hidden=true;
  const expandedDock=document.createElement('section');expandedDock.className='wf-expanded-dock';expandedDock.setAttribute('aria-label','游标测量与数据信息');expandedDock.hidden=true;
  const asideHeader=document.createElement('div');asideHeader.className='wf-aside-section-head';asideHeader.textContent='已选曲线';
  const catalogHeader=document.createElement('div');catalogHeader.className='wf-aside-section-head';catalogHeader.textContent='分析与信号';
  const catalogSlot=document.createElement('div');catalogSlot.className='wf-aside-catalog';
  const railFoot=document.createElement('div');railFoot.className='wf-rail-foot';
  const quickActionNodes=[...quickActions.children];

  root.insertBefore(quickBar,body);
  root.insertBefore(expandedTools,body);
  body.after(expandedDock);

  chart.classList.add('wf-chart');
  for(const node of [...chart.children])if(node!==plot&&!node.classList.contains('wf-native-view'))storage.append(node);
  if($('.wf-top'))storage.append($('.wf-top'));

  let currentDensity='compact';
  let currentRail='left';
  function computeRailMode(){
    const w=root.clientWidth||density.getSize?.()?.width||0;
    return (w>0&&w<500)?'top':'left';
  }
  function applyDensityLayout(densityMode){
    currentDensity=densityMode==='expanded'?'expanded':'compact';
    currentRail=computeRailMode();
    root.dataset.rail=currentRail;
    if(currentDensity==='expanded'){
      if(signals.open)signals.close();
      if(details.open)details.close();
      quickBar.hidden=false;
      expandedTools.hidden=false;
      expandedDock.hidden=false;
      aside.hidden=false;
      measureBtn.hidden=true;
      quickTraces.replaceChildren(runButton);
      quickActions.replaceChildren(...quickActionNodes);
      aside.replaceChildren(asideHeader,legend,catalogHeader,catalogSlot);
      catalogSlot.replaceChildren(...catalogNodes);
      expandedTools.replaceChildren(...toolbarNodes);
      expandedDock.replaceChildren(...detailNodes);
    }else if(currentRail==='left'){
      // Horizontal-first docked mode: put analysis list, signals, traces, and compact tools in the left rail
      // so the waveform canvas gets 100% of the vertical height (zero top toolbar).
      if(signals.open)signals.close();
      quickBar.hidden=true;
      expandedTools.hidden=true;
      expandedDock.hidden=true;
      aside.hidden=false;
      measureBtn.hidden=false;
      railFoot.replaceChildren(dcCtrl.element,...quickActionNodes.filter(n=>n!==dcCtrl.element),runButton);
      aside.replaceChildren(catalogSlot,legend,railFoot);
      catalogSlot.replaceChildren(...catalogNodes);
      for(const node of detailNodes)details.append(node);
      for(const node of toolbarNodes)details.append(node);
    }else{
      quickBar.hidden=false;
      expandedTools.hidden=true;
      expandedDock.hidden=true;
      aside.hidden=true;
      measureBtn.hidden=false;
      quickTraces.replaceChildren(legend,add);
      quickActions.replaceChildren(runButton,...quickActionNodes);
      for(const node of catalogNodes)signals.append(node);
      for(const node of detailNodes)details.append(node);
      for(const node of toolbarNodes)details.append(node);
    }
    panel.paint?.();
  }

  const help=dialog('波形快捷键','help');
  const keys=[['O','打开已有运行'],['F','适配全部时间范围'],['Z → 拖选','放大选定时间段'],['Shift+Z / −','缩小'],['+ / 滚轮','缩放'],['← / → / 拖动','平移'],['A / B → 点击','放置 A / B 游标'],['L','添加或搜索信号'],['M','查看测量值与数据详情'],['Delete','移除焦点所在信号'],['Esc','退出拖选 / 关闭对话框'],['?','快捷键帮助']];
  const table=document.createElement('table');for(const [key,description] of keys){const row=table.insertRow();row.insertCell().textContent=key;row.insertCell().textContent=description;}help.append(table);
  function show(d){
    if(!slot.isVisible())slot.setVisible(true);
    if(d===signals&&!aside.hidden){
      $('.wf-search')?.focus();
      return;
    }
    for(const other of dialogs)if(other.open&&other!==d)other.close();
    if(!d.open)d.showModal();
    if(d===signals)$('.wf-search').focus();
  }

  const density=observePanelDensity(root,{
    target:root,
    thresholds:'waveforms',
    onChange:next=>applyDensityLayout(next),
  });
  let railObserver=null;
  if(typeof ResizeObserver==='function'){
    railObserver=new ResizeObserver(()=>{
      if(!destroyed&&computeRailMode()!==currentRail)applyDensityLayout(currentDensity);
    });
    railObserver.observe(root);
  }
  applyDensityLayout(density.getMode());

  // Successful operations stay quiet. Read failures are reported in the shared status line.
  let lastError='';const statusObserver=new MutationObserver(()=>{const text=$('.wf-status').textContent;if(/失败|需有限|未提取|没有|未保存|过期|变化/.test(text)&&text!==lastError){lastError=text;host.notify(text,{kind:'warning'});}});
  statusObserver.observe($('.wf-status'),{childList:true,characterData:true,subtree:true});
  // A current probe can require an explicit terminal choice; do not hide that prompt.
  const choiceObserver=new MutationObserver(()=>{if(mode!=='none'&&slot.isVisible()&&$('.wf-choices button')&&currentDensity==='compact')show(details);});
  choiceObserver.observe($('.wf-choices'),{childList:true});
  const metadata=()=>{const ctx=host.context.getContext(),id=ctx?.run?.runId;root.title=`${id||'未选择运行'} · 滚轮缩放 · 悬停读数 · M 测量 · ? 快捷键`;runButton.textContent=id?'切换运行':'运行…';runButton.title=`${id||'打开已有运行'} (O)`;};
  let lastRun='',runLoading=Promise.resolve();
  const unsubscribe=host.context.subscribe(ctx=>{metadata();const id=ctx?.run?.runId||'';if(id!==lastRun){lastRun=id;runLoading=panel.setRun(id);}});
  const current=host.context.getContext()?.run?.runId;if(current){lastRun=current;runLoading=panel.setRun(current);}metadata();
  function key(e){
    // A waveform keystroke must not reach the schematic's document-level bindings.
    e.stopPropagation();
    if(e.defaultPrevented||e.isComposing||e.ctrlKey||e.metaKey||e.altKey||e.target.closest('input,textarea,select,[contenteditable=true]'))return;
    const k=e.key.toLowerCase(),click=action=>$(`[data-action="${action}"]`).click();
    if(k==='o'){e.preventDefault();show(runs);void listRuns();}
    else if(k==='l'){e.preventDefault();show(signals);}
    else if(k==='m'){e.preventDefault();if(currentDensity==='compact')show(details);else expandedDock.scrollIntoView?.({block:'nearest'});}
    else if(k==='?'){e.preventDefault();show(help);}
    else if(k==='a'||k==='b'){e.preventDefault();$('.wf-cursor-mode').value=k.toUpperCase();panel.setInteraction('pan');plot.focus();host.notify(`点击波形放置 ${k.toUpperCase()} 游标`);}
    else if(k==='z'){e.preventDefault();if(e.shiftKey)click('zoom-out');else{panel.setInteraction('zoom');plot.focus();host.notify('拖选时间段放大 · Esc 退出');}}
    else if(k==='escape'){e.preventDefault();panel.setInteraction('pan');plot.focus();}
    else if(k==='delete'||k==='backspace'){const trace=e.target.closest('.wf-trace');if(trace){e.preventDefault();trace.querySelector('button[aria-label]').click();}}
    else if(k==='f'){e.preventDefault();click('fit');}
    else if(k==='+'||k==='='){e.preventDefault();click('zoom-in');}
    else if(k==='-'){e.preventDefault();click('zoom-out');}
  }
  on(root,'keydown',key);
  on(plot,'contextmenu',e=>{e.preventDefault();show(help);});
  plot.title='滚轮缩放 · 拖动平移 · 点击放游标 · F 适配 · Z 框选放大 · A/B 游标 · L 信号 · ? 帮助';
  const unregister=[
    host.registerCommand({id:'window.waveforms.dock',menu:'window',label:'波形面板',run:()=>slot.setVisible(true)}),
    host.registerCommand({id:'plot.run',menu:'plot',label:'打开已有运行 (O)',run:()=>{show(runs);void listRuns();}}),
    host.registerCommand({id:'plot.signals',menu:'plot',label:'添加信号 (L)',run:()=>show(signals)}),
    host.registerCommand({id:'plot.measurements',menu:'plot',label:'波形测量 (M)',run:()=>show(details)}),
    host.registerCommand({id:'plot.shortcuts',menu:'plot',label:'波形快捷键 (?)',run:()=>show(help)})
  ];
  let destroyed=false;
  function setDcAnnotation(nextData,nextConfig=null){
    dcData=nextData||null;
    if(nextConfig)dcConfig={...dcConfig,...nextConfig};
    dcCtrl.setAvailable(Boolean(dcData));
    dcCtrl.setConfig(dcConfig);
    host.setSchematicDcAnnotation?.(dcData,dcConfig);
  }
  const controller={setPlotMode(value){mode=value;syncProbeButtons();},openWindow(){slot.setVisible(true);plot.focus();return {opened:true};},onSelection(ctx){void panel.probe(ctx);},setDcAnnotation,destroy(){if(destroyed)return;destroyed=true;bodyThemeObserver?.disconnect();railObserver?.disconnect();dcCtrl.destroy();density.destroy();unsubscribe();statusObserver.disconnect();choiceObserver.disconnect();listeners.forEach(fn=>fn());unregister.forEach(fn=>fn?.());for(const d of dialogs){if(d.open)d.close();d.remove();}quickBar.remove();expandedTools.remove();expandedDock.remove();panel.destroy();css.remove();}};
  const detach=host.plot.attach(controller);
  return {controller,setDcAnnotation,destroy(){detach?.();}};
}
