import {createDockview,themeLight} from '../../vendor/dockview/dockview.js';
import {remainingLayout,homeRelations,boundedFloat,shouldShareSchematicSidebar,panelOpenPosition} from './homes.js';
import {stylesheet} from '../styles.js';
import {observePanelDensity} from '../../../../modules/workspace/panel-density.js';
import {isMcpSingleStageMode,resolveDefaultWorkspacePanels,resolveEffectiveOnboardingPrefs} from '../onboarding-prefs.js';
import {createPanelPluginRegistry,orchestratePanelComposition} from './panel-plugins.js';

const TITLES={schematic:'原理图',simulation:'仿真',waveforms:'波形',ai:'AI',versions:'版本管理',veriloga:'Verilog-A'};
const SOLO_POPOUT_SIZES={schematic:[980,700],waveforms:[940,620],simulation:[560,680],ai:[540,740],versions:[720,620],veriloga:[760,640]};
const KEY='ic-studio.dockview.v1';
const KEY_MCP='ic-studio.dockview.mcp.v1';

function parseSoloPanelsFromUrl(){
  try{
    const params=new URLSearchParams(location.search);
    const raw=params.get('panels')||params.get('panel')||'';
    if(!raw.trim())return null;
    const ids=raw.split(',').map(s=>s.trim()).filter(id=>Boolean(TITLES[id]));
    return ids.length?ids:null;
  }catch{return null;}
}

/** The application owns component lifetime; Dockview owns only their placement. */
export async function mountDockview(ui){
  await stylesheet('./dockview/style.css');
  const soloPanels=parseSoloPanelsFromUrl();
  document.body.classList.add('ic-dockview');document.title=soloPanels?.length===1?`AInalog · ${TITLES[soloPanels[0]]}`:'AInalog';
  if(soloPanels){
    document.body.classList.add('ic-solo-panel');
    document.body.dataset.soloPanels=soloPanels.join(',');
  }
  const app=document.getElementById('app');
  const parking=document.createElement('div');parking.hidden=true;parking.id='studio-parked';document.body.append(parking);
  const area=document.createElement('div');area.id='studio-dockview';area.setAttribute('aria-label','可排列工作台');app.before(area);
  const nodes={schematic:app,...Object.fromEntries(Object.entries(ui.slots).map(([id,slot])=>[id,slot.element]))};
  nodes.waveforms.classList.add('studio-waveforms-content');
  const roots={},mounts={},densityObservers={};
  const DENSITY_PANELS=new Set(['waveforms','simulation','ai']);
  for(const [id,node] of Object.entries(nodes)){
    const root=document.createElement('section');
    root.className='studio-panel studio-panel-'+id;
    root.dataset.studioPanel=id;
    root.hidden=true;root.inert=true;
    root.setAttribute('aria-label',TITLES[id]);
    root.append(node);parking.append(root);roots[id]=root;
    if(DENSITY_PANELS.has(id)){
      densityObservers[id]=observePanelDensity(root,{target:root,thresholds:id});
    }
  }
  let restoring=false,saveTimer,saveFailed=false;const homes=new Map(),floatPositions=new Map(),dragHomes=new Map();
  let resizeFrame=null,schematicSize='',sharingSidebar=false;
  const resize=()=>{if(resizeFrame!==null)return;resizeFrame=requestAnimationFrame(()=>{resizeFrame=null;
    // Plot-only changes and floating moves must not relayout the entire RNL shell.
    const key=app.clientWidth+':'+app.clientHeight+':'+app.classList.contains('sidebar-hidden')+':'+document.documentElement.style.getPropertyValue('--sidebar-w');
    if(key===schematicSize||!app.clientWidth||!app.clientHeight)return;
    schematicSize=key;window.dispatchEvent(new Event('resize'));
  });};
  function panelSummary(panel){
    return panel?{isVisible:!!panel.api.isVisible,group:panel.group,locationType:panel.api.location.type}:null;
  }
  function moveWithScroll(node,target){
    if(!node||!target||node.parentElement===target)return false;
    const saved=[];
    for(const sc of node.querySelectorAll('.cg-exp-body,#source,#hierarchy-tree,#pane-usages,.cg-pool-drawer-body,.cg-va-code-wrap')){
      if(sc.scrollTop||sc.scrollLeft)saved.push([sc,sc.scrollTop,sc.scrollLeft]);
    }
    target.append(node);
    for(const [sc,top,left] of saved){sc.scrollTop=top;sc.scrollLeft=left;}
    return true;
  }
  function syncSharedSidebar(){
    if(!api)return;
    const vaPanel=api.getPanel('veriloga');
    const schPanel=api.getPanel('schematic');
    const shared=shouldShareSchematicSidebar({
      verilogaPanel:panelSummary(vaPanel),
      schematicPanel:panelSummary(schPanel),
      hasVerilogaMount:!!mounts.veriloga,
    });
    const prev=sharingSidebar;
    sharingSidebar=shared;
    if(shared){
      app.classList.add('cg-showing-veriloga');
      nodes.veriloga.dataset.sharedSidebar='true';
      moveWithScroll(nodes.veriloga,app);
      moveWithScroll(app,roots.veriloga);
    }else{
      app.classList.remove('cg-showing-veriloga');
      delete nodes.veriloga.dataset.sharedSidebar;
      moveWithScroll(nodes.veriloga,roots.veriloga);
      moveWithScroll(app,roots.schematic);
      if(prev&&schPanel?.api.isVisible){schematicSize='';resize();}
    }
  }
  function visibility(id,shown){
    const root=roots[id],target=shown?mounts[id]:parking;
    // Keep inactive content connected: RNL still resolves controls by document-wide IDs.
    // Dockview may detach an inactive tab's container during a restore or tab switch.
    if(target&&root.parentElement!==target)target.append(root);
    const changed=root.hidden!==!shown;
    if(changed){
      root.hidden=!shown;root.inert=!shown;ui.slots[id]?.visibilityChanged?.(shown);
    }
    syncSharedSidebar();
    if(changed&&id==='schematic'&&shown)resize();
  }

  let overlaySyncFrame=null;
  function clearPendingOverlayUpdates(){
    if(!api)return;
    for(const p of api.panels){
      try{p.group?.model?.renderContainer?.pendingUpdates?.delete?.(p.id);}catch{}
    }
  }
  function syncOverlaysNow(){
    if(!api)return;
    const areaRect=area.getBoundingClientRect();
    for(const id of Object.keys(TITLES)){
      const panel=api.getPanel(id);
      const visible=Boolean(panel?.api?.isVisible);
      if(!visible)continue;
      visibility(id,true);
      const mountEl=panel?.view?.content?.element;
      const overlay=mountEl?.parentElement;
      const rc=panel?.group?.model?.renderContainer;
      try{rc?.pendingUpdates?.delete?.(id);}catch{}
      try{rc?.updateAllPositions?.();}catch{}
      if(overlay?.classList?.contains('dv-render-overlay')){
        const contentBox=panel?.group?.element?.querySelector?.('.dv-content-container');
        const cr=contentBox?.getBoundingClientRect?.();
        if(cr&&cr.width>0&&cr.height>0&&areaRect.width>0&&areaRect.height>0){
          overlay.style.left=`${cr.left-areaRect.left}px`;
          overlay.style.top=`${cr.top-areaRect.top}px`;
          overlay.style.width=`${cr.width}px`;
          overlay.style.height=`${cr.height}px`;
          overlay.style.display='';
        }
      }
    }
  }
  function scheduleOverlaySync(){
    if(overlaySyncFrame!==null)cancelAnimationFrame(overlaySyncFrame);
    overlaySyncFrame=requestAnimationFrame(()=>{
      overlaySyncFrame=null;
      syncOverlaysNow();
      requestAnimationFrame(()=>{
        syncOverlaysNow();
        schematicSize='';
        resize();
      });
    });
  }

  let api=null;
  api=createDockview(area,{
    theme:themeLight,defaultRenderer:'always',singleTabMode:'default',floatingGroupBounds:'boundedWithinViewport',
    createComponent({id}){
      if(!roots[id])throw Error('Unknown Studio panel');
      const element=document.createElement('div');element.className='studio-panel-mount';mounts[id]=element;visibility(id,true);
      let subscription;
      return {element,init(params){subscription=params.api.onDidVisibilityChange(event=>visibility(id,event.isVisible));visibility(id,params.api.isVisible);},layout(){if(id==='schematic')resize();},
        dispose(){subscription?.dispose();if(mounts[id]===element){delete mounts[id];visibility(id,false);}}};
    },
    createRightHeaderActionComponent(group){
      const element=document.createElement('div');element.className='studio-panel-actions';
      const action=(label,text,fn)=>{const button=document.createElement('button');button.type='button';button.title=label;button.setAttribute('aria-label',label);button.textContent=text;button.onclick=fn;element.append(button);return button;};
      const float=action('浮动当前面板','↗',()=>{
        if(group.api.location.type==='floating'){dockGroup(group);return;}
        const panel=group.activePanel;if(!panel)return;
        dragHomes.delete(panel.id);const home=rememberHome(group,[panel.id]);homes.set(panel.id,home);
        const rect=area.getBoundingClientRect();
        let saved=floatPositions.get(panel.id);
        if(!saved&&DENSITY_PANELS.has(panel.id)){
          const w=Math.round(Math.min(1020,Math.max(760,rect.width-48)));
          const h=Math.round(Math.min(700,Math.max(500,rect.height-48)));
          saved={width:w,height:h,left:Math.max(12,Math.round((rect.width-w)/2)),top:Math.max(12,Math.round((rect.height-h)/2))};
        }
        api.addFloatingGroup(panel,boundedFloat(saved,rect));
        home.remaining=remainingLayout(api.toJSON(),home.ids);save();
      });
      action('在独立窗口中弹出当前面板','⧉',()=>{const id=group.activePanel?.id;if(id)popoutPanel(id);});
      action('最大化或还原当前面板','□',()=>{const p=group.activePanel?.api;if(p)p.isMaximized()?p.exitMaximized():p.maximize();});
      const update=()=>{const floating=group.api.location.type==='floating',label=floating?'放回主布局':'浮动当前面板';float.title=label;float.setAttribute('aria-label',label);float.textContent=floating?'↙':'↗';for(const p of group.panels||[]){if(roots[p.id])roots[p.id].dataset.panelLocation=group.api.location.type;densityObservers[p.id]?.refresh();}};
      const subscription=group.api.onDidLocationChange(update);
      return {element,init:update,dispose(){subscription.dispose();}};
    },
    createWatermarkComponent(){const element=document.createElement('div');element.className='studio-dock-empty';element.textContent='工作台已清空';const button=document.createElement('button');button.textContent='恢复默认布局';button.onclick=resetLayout;element.append(button);return {element,init(){}};}
  });
  function groupBox(group){const r=group.element.getBoundingClientRect(),parent=area.getBoundingClientRect();return {x:r.x-parent.x,y:r.y-parent.y,width:r.width,height:r.height};}
  function rememberHome(group,ids){
    const groups=api.groups.map(g=>({ids:g.panels.map(p=>p.id),box:groupBox(g),location:g.api.location.type}));
    const origin=groups.find(g=>g.ids.includes(ids[0]));
    return {ids,before:api.toJSON(),relations:homeRelations(origin,groups,ids),box:origin.box,area:{width:area.clientWidth,height:area.clientHeight}};
  }
  // Native drag-to-float also records the docked location before Dockview moves it.
  api.onWillDragPanel(event=>{if(event.panel.api.location.type==='grid')dragHomes.set(event.panel.id,rememberHome(event.panel.group,[event.panel.id]));});
  api.onWillDragGroup(event=>{const group=event.group;if(group.api.location.type==='grid'){const ids=group.panels.map(p=>p.id),home=rememberHome(group,ids);for(const id of ids)dragHomes.set(id,home);}});
  api.onDidMovePanel(event=>{if(event.panel.api.location.type==='grid')dragHomes.delete(event.panel.id);syncSharedSidebar();});
  function dockGroup(group){
    if(group.api.location.type!=='floating')return;
    const current=api.toJSON(),memberIds=group.panels.map(p=>p.id),home=homes.get(memberIds[0]);
    const float=current.floatingGroups?.find(g=>g.data.views?.includes(memberIds[0]));
    if(float)for(const id of memberIds)floatPositions.set(id,float.position);
    const sameMembers=home?.ids?.length===memberIds.length&&home.ids.every(id=>memberIds.includes(id));
    if(sameMembers&&home.remaining===remainingLayout(current,memberIds)){
      // No unrelated layout edit: replay the exact grid, including split sizes and tab order.
      restoring=true;try{clearPendingOverlayUpdates();api.fromJSON(home.before);}finally{restoring=false;}
    }else{
      const relation=home?.relations?.find(r=>api.getPanel(r.id)?.api.location.type==='grid');
      const primary=api.getPanel('schematic'),target=relation?api.getPanel(relation.id).group:(primary?.api.location.type==='grid'?primary.group:api.groups.find(g=>g.api.location.type==='grid'));
      const position=relation?.position||(memberIds.includes('veriloga')?'center':memberIds.includes('waveforms')?'bottom':'right');
      group.api.moveTo(target?{group:target,position,...(relation?.index!==undefined?{index:relation.index}:{})}:{position:'right'});
      const restored=api.getPanel(memberIds[0]);
      if(home?.box&&position!=='center'&&restored){
        const width=home.box.width*area.clientWidth/(home.area?.width||area.clientWidth),height=home.box.height*area.clientHeight/(home.area?.height||area.clientHeight);
        restored.api.setSize(position==='left'||position==='right'?{width}:{height});
      }
    }
    for(const id of memberIds)homes.delete(id);
    syncSharedSidebar();scheduleOverlaySync();resize();save();
  }
  const gridPanelIds=()=>Object.keys(TITLES).filter(k=>{const p=api.getPanel(k);return p&&p.api.location.type==='grid';});
  const exitMaximized=()=>{for(const k of Object.keys(TITLES)){const p=api.getPanel(k);if(p?.api?.isMaximized?.())p.api.exitMaximized();}};
  const getPanelState=()=>{
    const openIds=[],visibleIds=[],closedIds=[],floatingIds=[];
    let maximized=null;
    for(const id of Object.keys(TITLES)){
      const p=api.getPanel(id);
      if(p){
        openIds.push(id);
        if(p.api.isVisible)visibleIds.push(id);
        if(p.api.location.type==='floating')floatingIds.push(id);
        if(p.api.isMaximized?.())maximized=id;
      }else{
        closedIds.push(id);
      }
    }
    return {
      open:openIds,
      visible:visibleIds,
      closed:closedIds,
      active:api.activePanel?.id||null,
      maximized,
      floating:floatingIds,
    };
  };
  const closePanel=id=>{
    const p=api.getPanel(id);
    if(!p)return false;
    try{p.group?.model?.renderContainer?.pendingUpdates?.delete?.(id);}catch{}
    if(p.api.isMaximized?.())p.api.exitMaximized();
    p.api.close();
    scheduleOverlaySync();
    return true;
  };
  const singleStageMode=()=>!soloPanels&&isMcpSingleStageMode(resolveEffectiveOnboardingPrefs());
  const storageKey=()=>singleStageMode()?KEY_MCP:KEY;
  let stageSwitchHandler=null;
  let agentScheduledPanel=null;
  let agentBadgeTimer=null;
  const stageDock=document.createElement('nav');
  stageDock.id='mcp-stage-dock';
  stageDock.className='mcp-stage-dock';
  stageDock.setAttribute('aria-label','工作台视图切换');
  area.after(stageDock);

  const CORE_STAGE_TABS=[
    {id:'schematic',label:'原理图'},
    {id:'waveforms',label:'波形'},
    {id:'simulation',label:'仿真'},
    {id:'versions',label:'版本'},
  ];
  const CORE_STAGE_IDS=new Set(CORE_STAGE_TABS.map(t=>t.id));
  const EXTRA_STAGE_LABELS={veriloga:'Verilog-A',ai:'AI'};
  const collapseToSingleStage=focusId=>{
    if(!api)return false;
    const prevActive=focusId||api.activePanel?.id||'schematic';
    const openSet=new Set(Object.keys(TITLES).filter(id=>Boolean(api.getPanel(id))));
    for(const t of CORE_STAGE_TABS)openSet.add(t.id);
    if(TITLES[prevActive])openSet.add(prevActive);
    const ordered=[
      ...CORE_STAGE_TABS.map(t=>t.id).filter(id=>openSet.has(id)),
      ...[...openSet].filter(id=>!CORE_STAGE_IDS.has(id)&&TITLES[id]),
    ];
    restoring=true;homes.clear();dragHomes.clear();
    try{
      clearPendingOverlayUpdates();api.clear();
      let firstGroup=null;
      for(const id of ordered){
        const pos=firstGroup?{position:{referenceGroup:firstGroup,direction:'within'}}:{};
        const p=api.addPanel({id,component:id,title:TITLES[id],renderer:'always',...pos});
        if(!firstGroup)firstGroup=p.group;
      }
      api.layout(area.clientWidth,area.clientHeight);
      const target=api.getPanel(prevActive)||api.getPanel('schematic')||api.panels[0];
      target?.api?.setActive?.();
    }finally{restoring=false;}
    for(const id of Object.keys(roots))visibility(id,!!api.getPanel(id)?.api.isVisible);
    syncSharedSidebar();syncOverlaysNow();scheduleOverlaySync();save();resize();renderStageDock();emitPanelLayout();
    return true;
  };
  function renderStageDock(){
    const on=singleStageMode();
    document.body.classList.toggle('ic-mcp-single-stage',on);
    stageDock.hidden=!on;
    if(!on)return;
    const activeId=api?.activePanel?.id||'schematic';
    const tabs=[...CORE_STAGE_TABS];
    for(const extraId of Object.keys(TITLES)){
      if(CORE_STAGE_IDS.has(extraId))continue;
      if(api?.getPanel(extraId)||activeId===extraId){
        tabs.push({id:extraId,label:EXTRA_STAGE_LABELS[extraId]||TITLES[extraId]||extraId});
      }
    }
    stageDock.replaceChildren();
    for(const tab of tabs){
      const panel=api?.getPanel(tab.id)||null;
      const btn=document.createElement('button');
      btn.type='button';
      btn.className='mcp-stage-btn';
      btn.dataset.panel=tab.id;
      const isActive=activeId===tab.id;
      const isVisible=Boolean(panel?.api?.isVisible);
      if(isActive)btn.classList.add('is-active');
      else if(isVisible)btn.classList.add('is-visible');
      if(!panel)btn.classList.add('is-closed');
      btn.setAttribute('aria-pressed',String(isActive));
      btn.title=panel?'点击切换视图；拖动顶部标签页可上下/左右分屏组合':'点击重新打开此视图';
      btn.append(document.createTextNode(tab.label));
      if(agentScheduledPanel===tab.id){
        const dot=document.createElement('span');
        dot.className='mcp-stage-agent-dot';
        dot.title='Agent 已自动切换到此视图';
        btn.append(dot);
      }
      btn.onclick=()=>{
        if(agentScheduledPanel===tab.id)agentScheduledPanel=null;
        if(typeof stageSwitchHandler==='function')stageSwitchHandler(tab.id);
        else open(tab.id);
        renderStageDock();
      };
      stageDock.append(btn);
    }
    const isMultiGroup=(api?.groups?.length||0)>1||Boolean(api?.groups?.some?.(g=>g.api.location.type==='floating'));
    if(isMultiGroup){
      const div=document.createElement('span');
      div.className='mcp-stage-divider';
      stageDock.append(div);
      const mergeBtn=document.createElement('button');
      mergeBtn.type='button';
      mergeBtn.className='mcp-stage-collapse';
      mergeBtn.textContent='合回单窗';
      mergeBtn.title='把已分屏或浮动的窗口重新合并为单个标签页';
      mergeBtn.onclick=()=>collapseToSingleStage(activeId);
      stageDock.append(mergeBtn);
    }
  }
  const markAgentScheduledPanel=id=>{
    if(!singleStageMode()||!TITLES[id])return;
    agentScheduledPanel=id;
    clearTimeout(agentBadgeTimer);
    agentBadgeTimer=setTimeout(()=>{
      if(agentScheduledPanel===id){agentScheduledPanel=null;renderStageDock();}
    },8000);
    renderStageDock();
  };
  const setStageSwitchHandler=fn=>{stageSwitchHandler=typeof fn==='function'?fn:null;};

  const open=id=>{
    if(!TITLES[id])return null;
    for(const k of Object.keys(TITLES)){
      if(k===id)continue;
      const mp=api.getPanel(k);
      if(mp?.api?.isMaximized?.())mp.api.exitMaximized();
    }
    let panel=api.getPanel(id);
    const schematic=api.getPanel('schematic');
    if(singleStageMode()){
      const activeGridGroup=api.activePanel?.api?.location?.type==='grid'?api.activePanel.group:null;
      const schematicGridGroup=schematic?.api?.location?.type==='grid'?schematic.group:null;
      const primaryGroup=activeGridGroup||schematicGridGroup||api.groups.find(g=>g.api.location.type==='grid')||null;
      if(!panel){
        const pos=primaryGroup?{position:{referenceGroup:primaryGroup,direction:'within'}}:{};
        panel=api.addPanel({id,component:id,title:TITLES[id],renderer:'always',...pos});
      }
      panel.api.setActive();visibility(id,true);scheduleOverlaySync();renderStageDock();return panel;
    }
    if(!panel){
      const existing=gridPanelIds();
      const pos=panelOpenPosition(id,existing);
      const minOpts=(id==='simulation'||id==='ai')?{minimumWidth:260}:{};
      panel=api.addPanel({id,component:id,title:TITLES[id],renderer:'always',...minOpts,...pos});
      const dir=pos.position?.direction;
      const refId=pos.position?.referencePanel;
      const refPanel=typeof refId==='string'?api.getPanel(refId):refId;
      const w=area.clientWidth,h=area.clientHeight;
      if(w>0&&h>0&&dir){
        try{
          if(dir==='left'&&refPanel)refPanel.api.setSize({width:Math.min(380,Math.max(280,Math.round(w*0.30)))});
          else if(dir==='right')panel.api.setSize({width:Math.min(360,Math.max(260,Math.round(w*0.28)))});
          else if(dir==='below'&&id==='waveforms')panel.api.setSize({height:Math.round(h*0.40)});
          else if(dir==='above'&&id==='schematic'&&refPanel)refPanel.api.setSize({height:Math.round(h*0.40)});
          else if(dir==='above'&&id==='simulation'&&refPanel)refPanel.api.setSize({height:Math.round(h*0.46)});
          else if(dir==='below'&&id==='ai')panel.api.setSize({height:Math.round(h*0.46)});
        }catch{}
      }
    }else if(id==='veriloga'&&schematic&&panel.group!==schematic.group&&panel.api.location.type!=='floating'){
      panel.api.moveTo({group:schematic.group,position:'center'});
    }
    panel.api.setActive();visibility(id,true);scheduleOverlaySync();renderStageDock();return panel;
  };
  const setPanelMaximized=(id,flag=true)=>{
    if(!flag){
      if(id){const p=api.getPanel(id);if(p?.api?.isMaximized?.())p.api.exitMaximized();}
      else exitMaximized();
      scheduleOverlaySync();
      return true;
    }
    const p=open(id);
    if(!p)return false;
    if(!p.api.isMaximized?.())p.api.maximize();
    scheduleOverlaySync();
    return true;
  };
  const panelLayoutListeners=new Set();
  const emitPanelLayout=()=>{const st=getPanelState();for(const fn of panelLayoutListeners){try{fn(st);}catch{}}};
  function applyWorkspaceStartLayout(mode,agentMode){
    const prefs=resolveEffectiveOnboardingPrefs();
    const plan=resolveDefaultWorkspacePanels({
      workspaceStart:mode||prefs.workspaceStart||'full-workbench',
      agentMode:agentMode||prefs.agentMode||'acp',
    });
    restoring=true;homes.clear();dragHomes.clear();
    try{
      clearPendingOverlayUpdates();api.clear();
      if(plan.kind==='mcp-schematic'){
        const panelIds=Array.isArray(plan.panels)&&plan.panels.length?plan.panels:['schematic'];
        let firstGroup=null;
        for(const id of panelIds){
          if(!TITLES[id])continue;
          const pos=firstGroup?{position:{referenceGroup:firstGroup,direction:'within'}}:{};
          const p=api.addPanel({id,component:id,title:TITLES[id],renderer:'always',...pos});
          if(!firstGroup)firstGroup=p.group;
        }
        api.layout(area.clientWidth,area.clientHeight);
        const activePanel=api.getPanel(plan.active)||api.getPanel('schematic')||api.panels[0];
        activePanel?.api?.setActive?.();
      }else if(plan.kind==='agent-first'){
        const ai=open('ai');
        api.layout(area.clientWidth,area.clientHeight);
        ai?.api?.setActive?.();
      }else if(plan.kind==='mcp-workbench'){
        const s=open('schematic');
        api.addPanel({id:'simulation',component:'simulation',title:TITLES.simulation,renderer:'always',position:{referencePanel:s,direction:'right'},initialWidth:340,minimumWidth:260});
        api.addPanel({id:'waveforms',component:'waveforms',title:TITLES.waveforms,renderer:'always',position:{referencePanel:s,direction:'below'},initialHeight:300});
        api.layout(area.clientWidth,area.clientHeight);
        api.getPanel('simulation').api.setSize({width:Math.min(360,area.clientWidth*.28)});
        api.getPanel('waveforms').api.setSize({height:Math.round(area.clientHeight*.40)});
        s.api.setActive();
      }else{
        const s=open('schematic');
        api.addPanel({id:'simulation',component:'simulation',title:TITLES.simulation,renderer:'always',position:{referencePanel:s,direction:'right'},initialWidth:340,minimumWidth:260});
        api.addPanel({id:'waveforms',component:'waveforms',title:TITLES.waveforms,renderer:'always',position:{referencePanel:s,direction:'below'},initialHeight:300});
        api.addPanel({id:'ai',component:'ai',title:TITLES.ai,renderer:'always',position:{referencePanel:'simulation',direction:'below'},initialHeight:300,minimumWidth:260});
        api.layout(area.clientWidth,area.clientHeight);
        api.getPanel('simulation').api.setSize({width:Math.min(360,area.clientWidth*.28)});
        api.getPanel('waveforms').api.setSize({height:Math.round(area.clientHeight*.40)});
        api.getPanel('ai').api.setSize({height:Math.round(area.clientHeight*.40)});
        s.api.setActive();
      }
    }finally{restoring=false;}
    for(const id of Object.keys(roots))visibility(id,!!api.getPanel(id)?.api.isVisible);
    syncSharedSidebar();syncOverlaysNow();scheduleOverlaySync();save();resize();renderStageDock();emitPanelLayout();
  }
  function resetLayout(mode,agentMode){applyWorkspaceStartLayout(mode,agentMode);}
  const BUILTIN_PANEL_IDS=new Set(Object.keys(TITLES));
  function pruneUnknownPanels(rawLayout){
    if(!rawLayout||typeof rawLayout!=='object'||!rawLayout.panels)return null;
    const panels={};
    for(const [id,val] of Object.entries(rawLayout.panels)){
      if(BUILTIN_PANEL_IDS.has(id))panels[id]=val;
    }
    if(!Object.keys(panels).length)return null;
    const cleanViews=views=>Array.isArray(views)?views.filter(id=>Object.hasOwn(panels,id)):[];
    const pruneNode=node=>{
      if(!node||typeof node!=='object')return null;
      if(node.type==='leaf'&&node.data){
        const views=cleanViews(node.data.views);
        if(!views.length)return null;
        const activeView=views.includes(node.data.activeView)?node.data.activeView:views[0];
        return {...node,data:{...node.data,views,activeView}};
      }
      if(node.type==='branch'&&Array.isArray(node.data)){
        const kids=node.data.map(pruneNode).filter(Boolean);
        if(!kids.length)return null;
        return kids.length===1?kids[0]:{...node,data:kids};
      }
      return node;
    };
    const root=pruneNode(rawLayout.grid?.root);
    if(!root)return null;
    const floatingGroups=Array.isArray(rawLayout.floatingGroups)
      ?rawLayout.floatingGroups.map(fg=>{
        const views=cleanViews(fg?.data?.views);
        if(!views.length)return null;
        const activeView=views.includes(fg.data.activeView)?fg.data.activeView:views[0];
        return {...fg,data:{...fg.data,views,activeView}};
      }).filter(Boolean)
      :rawLayout.floatingGroups;
    return {...rawLayout,panels,grid:{...rawLayout.grid,root},...(floatingGroups?{floatingGroups}:{})};
  }
  function storedLayout(){
    const key=storageKey();
    const layout=pruneUnknownPanels(api.toJSON())||api.toJSON();
    const savedHomes=Object.fromEntries([...homes].filter(([id])=>BUILTIN_PANEL_IDS.has(id)));
    const savedFloats=Object.fromEntries([...floatPositions].filter(([id])=>BUILTIN_PANEL_IDS.has(id)));
    return {schema:key,layout,homes:savedHomes,floatPositions:savedFloats};
  }
  function save(){if(restoring||saveFailed||soloPanels)return;clearTimeout(saveTimer);saveTimer=setTimeout(()=>{try{localStorage.setItem(storageKey(),JSON.stringify(storedLayout()));}catch{saveFailed=true;ui.notify('布局无法保存；当前排列仍保留。',{kind:'warning'});}},180);}
  api.onDidLayoutChange(()=>{syncSharedSidebar();renderStageDock();if(restoring)return;const layout=api.toJSON();for(const [id,home] of dragHomes){if(api.getPanel(id)?.api.location.type==='floating'){home.remaining=remainingLayout(layout,home.ids);for(const member of home.ids)homes.set(member,home);dragHomes.delete(id);}}save();emitPanelLayout();});
  api.onDidRemovePanel(()=>queueMicrotask(()=>{for(const id of Object.keys(roots))if(!api.getPanel(id))visibility(id,false);syncSharedSidebar();renderStageDock();emitPanelLayout();}));
  api.onDidActivePanelChange?.(()=>{renderStageDock();emitPanelLayout();});
  for(const id of Object.keys(TITLES)){
    const slot=ui.slots[id]||{element:nodes[id],setBadge(){}};
    slot.setVisible=value=>{if(value)open(id);else closePanel(id);};
    slot.isVisible=()=>!!api.getPanel(id)?.api.isVisible;
    slot.toggle=()=>slot.isVisible()?slot.setVisible(false):slot.setVisible(true);
    ui.slots[id]=slot;
  }
  // Existing toolbar and Window commands retain the same component slots.
  for(const id of ['simulation','ai'])document.getElementById('studio-'+id+'-toggle').onclick=ui.slots[id].toggle;
  const toolbar=document.getElementById('studio-toolbar');
  const menubar=document.getElementById('menubar');
  const brand=toolbar?.querySelector('.studio-brand');
  if(brand&&menubar)menubar.before(brand);
  const menu=document.createElement('details');menu.className='studio-view-menu';const summary=document.createElement('summary');summary.textContent='窗口';menu.append(summary);
  const choices=document.createElement('div');
  for(const id of Object.keys(TITLES)){const b=document.createElement('button');b.textContent=TITLES[id];b.type='button';b.onclick=()=>{open(id);menu.open=false;};choices.append(b);}
  const reset=document.createElement('button');reset.type='button';reset.textContent='恢复默认布局';reset.onclick=()=>{resetLayout();menu.open=false;};choices.append(reset);menu.append(choices);toolbar.append(menu);
  const dockAll=document.createElement('button');dockAll.type='button';dockAll.textContent='收回所有浮动面板';dockAll.onclick=()=>{const ids=api.groups.filter(g=>g.api.location.type==='floating').map(g=>g.panels[0]?.id);for(const id of ids){const group=api.getPanel(id)?.group;if(group)dockGroup(group);}menu.open=false;};choices.insertBefore(dockAll,reset);
  const tileBtn=document.createElement('button');tileBtn.type='button';tileBtn.textContent='平铺整理独立弹窗';tileBtn.onclick=()=>{tilePopouts();menu.open=false;};choices.insertBefore(tileBtn,reset);
  const recallBtn=document.createElement('button');recallBtn.type='button';recallBtn.textContent='收回独立弹窗回工作台';recallBtn.onclick=()=>{recallPopouts();menu.open=false;};choices.insertBefore(recallBtn,reset);
  let restored=false;
  const startupPrefs=resolveEffectiveOnboardingPrefs();
  const startupKey=storageKey();
  if(soloPanels){
    restoring=true;
    try{
      clearPendingOverlayUpdates();api.clear();
      for(const id of soloPanels)open(id);
      api.layout(area.clientWidth,area.clientHeight);
      api.getPanel(soloPanels[0])?.api?.setActive?.();
    }finally{restoring=false;}
    restored=true;
  }else{
    try{const raw=localStorage.getItem(startupKey);if(raw){const stored=JSON.parse(raw);if(stored.schema!==startupKey||!stored.layout)throw Error('未知布局格式');const clean=pruneUnknownPanels(stored.layout);if(!clean)throw Error('未知布局格式');for(const [id,home] of Object.entries(stored.homes||{}))if(BUILTIN_PANEL_IDS.has(id)&&home?.before&&Array.isArray(home.ids)&&Array.isArray(home.relations))homes.set(id,home);for(const [id,position] of Object.entries(stored.floatPositions||{}))if(BUILTIN_PANEL_IDS.has(id))floatPositions.set(id,position);restoring=true;api.fromJSON(clean);restoring=false;restored=true;}}
    catch(error){restoring=false;ui.notify('保存的布局不可用，已恢复默认布局：'+error.message,{kind:'warning'});}
  }
  if(!restored)resetLayout(startupPrefs.workspaceStart,startupPrefs.agentMode);
  else{
    const currentPanels=gridPanelIds();
    if(!soloPanels&&singleStageMode()&&(!currentPanels.length||(currentPanels.length===1&&currentPanels[0]==='ai'))){
      applyWorkspaceStartLayout('agent-first','mcp');
    }
    const vaPanel=api.getPanel('veriloga'),schematicPanel=api.getPanel('schematic');
    if(vaPanel&&schematicPanel&&vaPanel.group!==schematicPanel.group&&vaPanel.api.location.type==='grid'){
      vaPanel.api.moveTo({group:schematicPanel.group,position:'center'});
    }
  }
  const urlFocusPanel=(()=>{try{const v=new URLSearchParams(location.search).get('focus')||'';return TITLES[v]?v:null;}catch{return null;}})();
  if(urlFocusPanel&&!soloPanels){
    open(urlFocusPanel);
  }
  renderStageDock();
  for(const id of Object.keys(roots))visibility(id,!!api.getPanel(id)?.api.isVisible);
  window.addEventListener('beforeunload',()=>{clearTimeout(saveTimer);if(soloPanels||restoring||saveFailed)return;try{localStorage.setItem(storageKey(),JSON.stringify(storedLayout()));}catch{}});
  const pluginRegistry=createPanelPluginRegistry();
  const pluginDisposers=new Map();
  const floatPanel=id=>{
    const panel=open(id);
    if(!panel)return false;
    if(panel.api.location.type==='floating')return true;
    const group=panel.group;
    dragHomes.delete(panel.id);
    let home=null;
    if(group){home=rememberHome(group,[panel.id]);homes.set(panel.id,home);}
    const rect=area.getBoundingClientRect();
    let saved=floatPositions.get(panel.id);
    if(!saved){
      const w=Math.round(Math.min(960,Math.max(520,rect.width*0.62)));
      const h=Math.round(Math.min(680,Math.max(420,rect.height*0.68)));
      saved={width:w,height:h,left:Math.max(12,Math.round((rect.width-w)/2)),top:Math.max(12,Math.round((rect.height-h)/2))};
    }
    api.addFloatingGroup(panel,boundedFloat(saved,rect));
    if(home)home.remaining=remainingLayout(api.toJSON(),home.ids);
    scheduleOverlaySync();save();emitPanelLayout();
    return true;
  };
  const dockPanel=id=>{
    const panel=api.getPanel(id);
    if(!panel||panel.api.location.type!=='floating')return false;
    dockGroup(panel.group);
    return true;
  };
  const registerPanel=rawSpec=>{
    const spec=pluginRegistry.register(rawSpec);
    TITLES[spec.id]=spec.title;
    if(!roots[spec.id]){
      const content=spec.element||document.createElement('div');
      content.classList.add('studio-dock-content');
      if(!content.id)content.id='studio-'+spec.id+'-content';
      const root=document.createElement('section');
      root.className='studio-panel studio-panel-'+spec.id;
      root.dataset.studioPanel=spec.id;
      root.hidden=true;root.inert=true;
      root.setAttribute('aria-label',spec.title);
      root.append(content);parking.append(root);roots[spec.id]=root;
      const listeners=new Set();let shown=false;
      const slot={
        element:content,
        onVisibility(fn){listeners.add(fn);return()=>listeners.delete(fn);},
        visibilityChanged(value){shown=value;for(const fn of listeners)fn(value);},
        isVisible:()=>!!api.getPanel(spec.id)?.api.isVisible,
        setVisible(value){if(value)open(spec.id);else closePanel(spec.id);},
        toggle(){return this.isVisible()?this.setVisible(false):this.setVisible(true);},
        setBadge(){},
      };
      ui.slots[spec.id]=slot;
      if(spec.mount){
        try{
          const dispose=spec.mount(content,{id:spec.id,open,close:closePanel,floatPanel,dockPanel,ui});
          if(typeof dispose==='function')pluginDisposers.set(spec.id,dispose);
        }catch{}
      }
      if(choices&&dockAll){
        const b=document.createElement('button');
        b.type='button';b.textContent=spec.title;b.dataset.pluginMenu=spec.id;
        b.onclick=()=>{if(spec.floatDefault)floatPanel(spec.id);else open(spec.id);menu.open=false;};
        choices.insertBefore(b,dockAll);
      }
    }
    return spec;
  };
  const unregisterPanel=id=>{
    closePanel(id);
    if(!pluginRegistry.unregister(id))return false;
    try{pluginDisposers.get(id)?.();}catch{}
    pluginDisposers.delete(id);
    roots[id]?.remove?.();delete roots[id];delete TITLES[id];delete ui.slots[id];
    choices?.querySelector?.(`[data-plugin-menu="${id}"]`)?.remove?.();
    emitPanelLayout();
    return true;
  };
  const popoutHandles=new Map();
  const winChannel=typeof BroadcastChannel==='function'?new BroadcastChannel('ainalog.window-orchestrator.v1'):null;
  const computeTileRect=(index,total)=>{
    const sw=Math.max(900,window.screen?.availWidth||1440);
    const sh=Math.max(640,window.screen?.availHeight||900);
    const sx=window.screen?.availLeft||0;
    const sy=window.screen?.availTop||0;
    const gap=12;
    if(total<=1){
      const w=Math.min(1100,sw-gap*2),h=Math.min(760,sh-gap*2);
      return {left:sx+Math.round((sw-w)/2),top:sy+Math.round((sh-h)/2),width:w,height:h};
    }
    if(total===2){
      const w=Math.floor((sw-gap*3)/2),h=sh-gap*2;
      return {left:sx+gap+(index%2)*(w+gap),top:sy+gap,width:w,height:h};
    }
    const cols=2,rows=Math.ceil(total/cols);
    const w=Math.floor((sw-gap*(cols+1))/cols),h=Math.floor((sh-gap*(rows+1))/rows);
    return {left:sx+gap+(index%cols)*(w+gap),top:sy+gap+Math.floor(index/cols)*(h+gap),width:w,height:h};
  };
  const livePopouts=()=>{
    for(const [k,h] of popoutHandles)if(!h||h.closed)popoutHandles.delete(k);
    return [...popoutHandles.entries()];
  };
  const tilePopouts=()=>{
    const entries=livePopouts();
    entries.forEach(([,h],idx)=>{
      const r=computeTileRect(idx,entries.length);
      try{h.moveTo(r.left,r.top);h.resizeTo(r.width,r.height);h.focus();}catch{}
    });
    return entries.length;
  };
  const recallPopouts=()=>{
    const entries=livePopouts();
    for(const [id,h] of entries){
      try{h.close();}catch{}
      popoutHandles.delete(id);
      open(id);
    }
    winChannel?.postMessage?.({type:'recall'});
    return entries.length;
  };
  const popoutPanel=(id,{width,height,left,top}={})=>{
    if(!TITLES[id])return null;
    const existing=popoutHandles.get(id);
    if(existing&&!existing.closed){existing.focus();return existing;}
    const count=livePopouts().length+1;
    const rect=computeTileRect(count-1,count);
    const [dw,dh]=SOLO_POPOUT_SIZES[id]||[rect.width,rect.height];
    const w=Math.round(width||(count>1?rect.width:dw));
    const h=Math.round(height||(count>1?rect.height:dh));
    const l=Math.round(left??rect.left);
    const t=Math.round(top??rect.top);
    const u=new URL(location.href);
    u.searchParams.set('layout','dockview');
    u.searchParams.set('panel',id);
    u.searchParams.delete('panels');
    const winRef=window.open(u.toString(),`ainalog-panel-${id}`,`popup=yes,left=${l},top=${t},width=${w},height=${h},resizable=yes,scrollbars=yes`);
    if(winRef){
      popoutHandles.set(id,winRef);
      if(count>1)tilePopouts();
    }
    return winRef;
  };
  const orchestratePopouts=ids=>{
    const list=(Array.isArray(ids)?ids:[]).filter(id=>Boolean(TITLES[id]));
    for(const [k,h] of livePopouts()){if(!list.includes(k)){try{h.close();}catch{}popoutHandles.delete(k);}}
    list.forEach((id,idx)=>{
      const r=computeTileRect(idx,list.length);
      popoutPanel(id,r);
    });
    tilePopouts();
    return list;
  };
  if(soloPanels&&winChannel){
    winChannel.onmessage=ev=>{if(ev.data?.type==='recall'){try{window.close();}catch{}}};
  }
  const orchestratePanels=directive=>orchestratePanelComposition({
    open,close:closePanel,floatPanel,dockPanel,setPanelMaximized,exitMaximized,
  },directive);

  // Read-only handle for integration checks and controlled Window actions.
  Object.defineProperty(window,'ICStudioDock',{value:Object.freeze({api,open,close:closePanel,reset:resetLayout,applyWorkspaceStartLayout,collapseToSingleStage,getPanelState,setPanelMaximized,exitMaximized,floatPanel,dockPanel,popoutPanel,tilePopouts,recallPopouts,orchestratePopouts,registerPanel,unregisterPanel,listPanels:()=>pluginRegistry.list(),orchestratePanels}),writable:false});
  const onPanelLayoutChange=fn=>{if(typeof fn!=='function')return()=>{};panelLayoutListeners.add(fn);return()=>panelLayoutListeners.delete(fn);};
  return {...ui,resetLayout,applyWorkspaceStartLayout,collapseToSingleStage,getPanelState,closePanel,setPanelMaximized,exitMaximized,floatPanel,dockPanel,popoutPanel,tilePopouts,recallPopouts,orchestratePopouts,registerPanel,unregisterPanel,listPanels:()=>pluginRegistry.list(),orchestratePanels,onPanelLayoutChange,setStageSwitchHandler,markAgentScheduledPanel,syncStageDock:renderStageDock};
}
