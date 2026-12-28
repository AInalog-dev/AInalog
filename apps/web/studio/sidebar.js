// Host-level schematic sidebar focused solely on Library Manager (Local & Remote)
// and Circuit Hierarchy / Submodules — without modifying vendored RNL files.
import {current,doc,path,selected} from '../vendor/rnl-viewer/state.js';
import {showView,view} from '../vendor/rnl-viewer/drawing.js';
import {select} from '../vendor/rnl-viewer/selection.js';
import {uncalledRoots} from '../vendor/rnl-viewer/roots.js';
import {levelTree,localLevel} from '../vendor/rnl-viewer/level-tree.js';
import {navigate} from '../vendor/rnl-viewer/navigation.js';
import {currentSource} from '../vendor/rnl-viewer/open.js';
import {enterHost,pathRow} from '../vendor/rnl-viewer/subcircuits.js';
import {setPane,setProblems,setSidebarWidth,upright} from '../vendor/rnl-viewer/panels.js';
import {load,save} from '../vendor/rnl-viewer/util.js';
import {indexLibraryVerilogAFiles,indexSnapshotVerilogAFiles} from '../library/veriloga.js';
import {
  SIDEBAR_DEFAULT_WIDTH,
  buildCircuitHierarchyTree,
  buildProjectExplorerSummary,
  clampSidebarWidth,
  computeWideSidebarWidth,
  filterHierarchyTree,
  findInstanceObjectIndex,
  findObjectSymbolCenter,
  resolveSelectedTreePath,
} from './sidebar-model.js';

export function mountSchematicSidebar({
  getProjectState=()=>({}),
  onOpenLibraryManager=null,
  onOpenLocalLibrary=null,
  isRemoteLibraryConnected=()=>false,
  onOpenCell=null,
  onOpenVerilogA=null,
  onOpenSchematic=null,
  resolveVerilogA=null,
}={}){
  const app=document.getElementById('app');
  const sidebar=document.getElementById('sidebar');
  const vsplit=document.getElementById('vsplit');
  const paneFiles=document.getElementById('pane-files');
  const sideHead=sidebar?.querySelector('.side-head');
  const viewTabs=sidebar?.querySelector('.view-tabs');
  const hideBtn=document.getElementById('hide-sidebar');
  if(!app||!sidebar||!vsplit||!paneFiles||!sideHead||!viewTabs)return {refresh(){},destroy(){}};

  let disposed=false,query='',lastDocRef=null,lastDocPath=null,lastDiagnosticsKey='',docVersion=0,lastStructureKey='';
  const expandedPaths=new Set(['0']);

  const el=(tag,text,cls)=>{const n=document.createElement(tag);if(text!==undefined)n.textContent=text;if(cls)n.className=cls;return n;};

  // --- 1. Resizable sidebar width helpers (drag or double-click splitter) ---
  function applyWidth(px,{persist=false}={}){
    const clamped=clampSidebarWidth(px,app.clientWidth);
    setSidebarWidth(clamped);
    document.documentElement.style.setProperty('--sidebar-w',`${clamped}px`);
    if(persist)save('sidebar-width',clamped);
    return clamped;
  }

  function currentSidebarWidth(){
    const measured=sidebar.getBoundingClientRect().width;
    if(measured>0)return Math.round(measured);
    const cssVal=parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--sidebar-w'));
    return Number.isFinite(cssVal)&&cssVal>0?Math.round(cssVal):SIDEBAR_DEFAULT_WIDTH;
  }

  const onSplitterDoubleClick=()=>{
    if(upright.matches)return;
    const now=currentSidebarWidth();
    if(Math.abs(now-SIDEBAR_DEFAULT_WIDTH)<=24){
      applyWidth(computeWideSidebarWidth(app.clientWidth),{persist:true});
    }else{
      applyWidth(SIDEBAR_DEFAULT_WIDTH,{persist:true});
    }
    window.dispatchEvent(new Event('resize'));
  };
  vsplit.addEventListener('dblclick',onSplitterDoubleClick);

  const onSplitterPointerUp=()=>{
    if(upright.matches)return;
    requestAnimationFrame(()=>{
      if(disposed)return;
      const cssVal=parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--sidebar-w'));
      if(Number.isFinite(cssVal)&&cssVal>0){
        const clamped=clampSidebarWidth(cssVal,app.clientWidth);
        if(Math.abs(clamped-cssVal)>1){
          document.documentElement.style.setProperty('--sidebar-w',`${clamped}px`);
          save('sidebar-width',clamped);
        }
      }
      window.dispatchEvent(new Event('resize'));
    });
  };
  vsplit.addEventListener('pointerup',onSplitterPointerUp);
  vsplit.addEventListener('pointercancel',onSplitterPointerUp);
  vsplit.title='拖动调整侧边栏宽度';

  const appResizeObserver=new ResizeObserver(()=>{
    if(disposed||upright.matches||app.classList.contains('sidebar-hidden'))return;
    const cssVal=parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--sidebar-w'));
    if(Number.isFinite(cssVal)&&cssVal>0){
      const clamped=clampSidebarWidth(cssVal,app.clientWidth);
      if(clamped<cssVal-1)document.documentElement.style.setProperty('--sidebar-w',`${clamped}px`);
    }
  });
  appResizeObserver.observe(app);

  // Restore saved user width (defaulting to a comfortable 280px instead of cramped 200px).
  const storedWidth=load('sidebar-width',null);
  applyWidth(storedWidth&&Number(storedWidth)>=200?Number(storedWidth):SIDEBAR_DEFAULT_WIDTH,{persist:false});

  // --- 2. Compact header: distinctive iconic Library Manager button + width/hide controls (hide unused RNL tabs) ---
  sidebar.classList.add('cg-sidebar-clean');
  const libIconBtn=el('button',undefined,'cg-lib-icon-btn');
  libIconBtn.type='button';
  libIconBtn.dataset.action='open-library-manager';
  libIconBtn.setAttribute('aria-label','打开 Library Manager（本地电路库、远端服务器库与导入本地网表）');
  libIconBtn.title='打开 Library Manager（本地电路库 · 远端服务器库 · 导入本地网表）';
  const SVG_NS='http://www.w3.org/2000/svg';
  const libSvg=document.createElementNS(SVG_NS,'svg');
  libSvg.setAttribute('class','cg-lib-svg');
  libSvg.setAttribute('viewBox','0 0 18 18');
  libSvg.setAttribute('width','15');
  libSvg.setAttribute('height','15');
  libSvg.setAttribute('fill','none');
  libSvg.setAttribute('stroke','currentColor');
  libSvg.setAttribute('stroke-width','1.6');
  libSvg.setAttribute('stroke-linecap','round');
  libSvg.setAttribute('stroke-linejoin','round');
  libSvg.setAttribute('aria-hidden','true');
  for(const [tag,attrs] of [
    ['rect',{x:'2.2',y:'2.6',width:'3.6',height:'10.8',rx:'0.8'}],
    ['rect',{x:'7',y:'2.6',width:'3.6',height:'10.8',rx:'0.8'}],
    ['path',{d:'M12 3.3l3.1 10.1'}],
    ['path',{d:'M1.8 15.6h14.4'}],
  ]){
    const node=document.createElementNS(SVG_NS,tag);
    for(const [k,v] of Object.entries(attrs))node.setAttribute(k,v);
    libSvg.append(node);
  }
  const libDot=el('span',undefined,'cg-lib-remote-dot');
  libDot.hidden=true;
  libIconBtn.append(libSvg,el('span','电路库','cg-lib-icon-label'),libDot);
  libIconBtn.addEventListener('click',()=>{
    if(typeof onOpenLibraryManager==='function')onOpenLibraryManager();
    else onOpenLocalLibrary?.();
  });
  sideHead.insertBefore(libIconBtn,viewTabs);

  const commentsTabBtn=el('button',undefined,'cg-comments-tab-btn');
  commentsTabBtn.type='button';
  commentsTabBtn.dataset.action='toggle-comments-pane';
  commentsTabBtn.title='切换电路层级 / 原生 RNL 批注面板（快捷键 8）';
  const commentsTabBadge=el('span','','cg-comments-tab-badge');
  commentsTabBadge.hidden=true;
  commentsTabBtn.append(el('span','批注'),commentsTabBadge);
  const paneComments=document.getElementById('pane-comments');
  function syncCommentsTabBtn(){
    const open=Boolean(paneComments&&!paneComments.hidden);
    commentsTabBtn.classList.toggle('is-active',open);
    commentsTabBtn.setAttribute('aria-pressed',String(open));
    const count=(doc?.levels?.[current]?.comments||[]).filter(c=>!c.resolved).length;
    commentsTabBadge.textContent=String(count);
    commentsTabBadge.hidden=count<=0;
  }
  commentsTabBtn.addEventListener('click',()=>{
    const open=Boolean(paneComments&&!paneComments.hidden);
    setPane(open?'files':'comments');
    syncCommentsTabBtn();
  });
  sideHead.insertBefore(commentsTabBtn,viewTabs);

  // Keep the files/explorer pane active; source netlist remains available via the top "源码…" button.
  setPane('files');
  syncCommentsTabBtn();

  function syncDiagnosticsFold(){
    if(!doc)return;
    const issues=(doc.diagnostics||[]).filter(d=>d.severity==='error'||d.severity==='warning');
    const key=`${doc.path||''}:${issues.length}`;
    if(key===lastDiagnosticsKey)return;
    lastDiagnosticsKey=key;
    setProblems(issues.length>0,false);
  }

  // --- 3. Compact Project Header + Circuit Hierarchy Explorer inside `#pane-files` ---
  // Keep vendored RNL's raw file-pool controls mounted in a hidden container so internal IDs stay intact.
  const existingPoolNodes=[...paneFiles.children].filter(node=>!node.classList.contains('cg-library-entry')&&!node.classList.contains('cg-project-explorer')&&!node.classList.contains('cg-pool-hidden'));
  const oldEntry=paneFiles.querySelector('.cg-library-entry');
  if(oldEntry)oldEntry.hidden=true;

  const explorer=el('section',undefined,'cg-project-explorer');
  explorer.setAttribute('aria-label','电路库与层级');

  const hiddenPool=el('div',undefined,'cg-pool-hidden');
  hiddenPool.hidden=true;
  for(const node of existingPoolNodes)hiddenPool.append(node);

  paneFiles.prepend(explorer);
  paneFiles.append(hiddenPool);

  // Build slim project header + search + scrollable hierarchy body inside explorer
  const header=el('div',undefined,'cg-exp-header');
  const titleRow=el('div',undefined,'cg-exp-title-row');
  const titleText=el('strong','','cg-exp-title');
  const badgeText=el('span','','cg-exp-badge');
  titleRow.append(titleText,badgeText);
  const subtitleText=el('div','','cg-exp-subtitle');
  header.append(titleRow,subtitleText);

  const searchWrap=el('div',undefined,'cg-exp-search');
  const searchInput=document.createElement('input');
  searchInput.type='search';
  searchInput.placeholder='筛选层级实例或模块名…';
  searchInput.setAttribute('aria-label','筛选当前项目电路层级');
  searchInput.spellcheck=false;
  searchInput.addEventListener('input',()=>{query=searchInput.value;renderExplorer();});
  searchInput.addEventListener('keydown',event=>{
    if(event.key==='Escape'&&searchInput.value){searchInput.value='';query='';renderExplorer();event.stopPropagation();}
  });
  searchWrap.append(searchInput);

  const scrollBody=el('div',undefined,'cg-exp-body');
  explorer.append(header,searchWrap,scrollBody);

  function activeTreePath(){
    if(!doc||!doc.levels?.length)return null;
    const direct=pathRow();
    if(direct)return direct;
    // Fallback: locate first path reaching `current`
    const find=(lvIdx,pKey,above)=>{
      if(lvIdx===current)return pKey;
      if(above.includes(lvIdx))return null;
      const kids=doc.levels[lvIdx]?.children||[];
      for(let i=0;i<kids.length;i++){
        if(kids[i].level===null||kids[i].level===undefined)continue;
        const found=find(kids[i].level,`${pKey}/${i}`,above.concat(lvIdx));
        if(found)return found;
      }
      return null;
    };
    const fromTop=find(0,'0',[]);
    if(fromTop)return fromTop;
    for(const r of uncalledRoots()){
      const localIdx=localLevel(r);
      if(localIdx<=0)continue;
      const found=find(localIdx,`r${r}`,[]);
      if(found)return found;
    }
    return null;
  }

  function ensureAncestorsExpanded(activePath){
    if(!activePath)return;
    const parts=activePath.split('/');
    for(let i=1;i<parts.length;i++){
      expandedPaths.add(parts.slice(0,i).join('/'));
    }
  }

  function openVerilogANode(node){
    if(node.veriloga&&typeof onOpenVerilogA==='function'){
      void onOpenVerilogA(node.veriloga,{instanceName:node.instance,masterName:node.master,reveal:true});
    }
  }

  function navigateToNode(node,options={}){
    if(node.kind==='veriloga'){
      openVerilogANode(node);
      return;
    }
    if(node.kind==='defined-elsewhere'&&Number.isInteger(node.host)){
      void enterHost(node.host,options);
      onOpenSchematic?.();
      requestAnimationFrame(()=>renderExplorer());
      return;
    }
    if(node.level===null||node.level===undefined||!doc)return;
    const entry=currentSource();
    const steps=(node.steps?.length?node.steps:[{level:node.level,via:null}]).map(step=>({
      level:step.level,
      via:step.via??null,
      entry,
    }));
    if(!options.newWindow)window.dispatchEvent(new Event('viewer-navigate'));
    void navigate({path:steps,selection:null,reveal:true},options);
    onOpenSchematic?.();
    requestAnimationFrame(()=>renderExplorer());
  }

  function centerAndSelectOnCurrentLevel(levelIndex,instanceName,preservedScale=null){
    if(!doc||levelIndex===null||levelIndex===undefined||current!==levelIndex)return false;
    const objIdx=findInstanceObjectIndex(doc,levelIndex,instanceName);
    if(objIdx<0)return false;
    const lv=doc.levels?.[current];
    const center=lv?findObjectSymbolCenter(lv,objIdx):null;
    const scale=Number.isFinite(preservedScale)&&preservedScale>0
      ?preservedScale
      :(view&&Number.isFinite(view.k)?view.k:null);
    if(center&&scale!==null){
      showView({center,scale});
    }
    select(objIdx,'drawing');
    return true;
  }

  function syncTreeRowStates(activePath){
    const selectedPath=resolveSelectedTreePath(doc,activePath,current,selected);
    for(const row of scrollBody.querySelectorAll('.cg-exp-node')){
      const rowPath=row.dataset.path||'';
      const hasLevel=row.dataset.level!==undefined&&row.dataset.level!=='';
      const rowLevel=hasLevel?Number(row.dataset.level):null;
      const isActivePath=Boolean(activePath&&rowPath===activePath);
      const isCurrentLevel=rowLevel!==null&&rowLevel===current;
      const isSelectedNode=Boolean(selectedPath&&rowPath===selectedPath);
      row.classList.toggle('is-active',isActivePath);
      row.classList.toggle('is-current',!isActivePath&&isCurrentLevel);
      row.classList.toggle('is-selected',isSelectedNode);
      row.setAttribute('aria-selected',isSelectedNode?'true':'false');
    }
  }

  function focusInstanceNode(node){
    if(!doc||node.parentLevel===null||node.parentLevel===undefined)return;
    onOpenSchematic?.();
    const activePath=activeTreePath();
    const sameLevel=current===node.parentLevel;
    const samePath=sameLevel&&(!node.parentPathKey||activePath===node.parentPathKey);
    if(samePath){
      centerAndSelectOnCurrentLevel(node.parentLevel,node.instance);
      syncTreeRowStates(activePath);
      return;
    }
    const preservedScale=sameLevel&&view&&Number.isFinite(view.k)?view.k:null;
    const entry=currentSource();
    const parentSteps=(node.parentSteps?.length?node.parentSteps:[{level:node.parentLevel,via:null}]).map(step=>({
      level:step.level,
      via:step.via??null,
      entry,
    }));
    window.dispatchEvent(new Event('viewer-navigate'));
    const navResult=navigate({path:parentSteps,selection:null,reveal:false},{newWindow:false});
    const finalize=()=>{
      if(disposed)return;
      centerAndSelectOnCurrentLevel(node.parentLevel,node.instance,preservedScale);
      syncTreeRowStates(activeTreePath());
    };
    if(navResult&&typeof navResult.then==='function'){
      void navResult.then(finalize);
    }else{
      finalize();
    }
  }

  function collectProjectVerilogA(state){
    if(state.importedProject?.rnlSnapshot){
      return indexSnapshotVerilogAFiles(state.importedProject.rnlSnapshot,{
        origin:state.importedProject.origin==='ssh'?`SSH · ${state.importedProject.sshTarget||''}`:'本地导入',
      }).list;
    }
    if(state.activeLibrary?.library){
      return indexLibraryVerilogAFiles([state.activeLibrary.library],state.activeLibrary.library.id).list;
    }
    return [];
  }

  function renderTreeSection(treeModel,activePath,selectedPath,isFiltering){
    const section=el('div',undefined,'cg-exp-section');
    const secHead=el('div',undefined,'cg-exp-sec-head');
    secHead.append(
      el('span','电路层级结构','cg-exp-sec-title'),
      el('span',treeModel.totalLevels>1?`${treeModel.totalLevels} 层 · ${treeModel.totalInstances} 实例`:'单层电路','cg-exp-sec-count'),
    );
    section.append(secHead);

    const list=el('div',undefined,'cg-exp-tree');
    list.setAttribute('role','tree');
    list.setAttribute('aria-label','当前电路层级树');

    const rootFiltered=isFiltering?filterHierarchyTree(treeModel.root,query):treeModel.root;
    const uncalledFiltered=(treeModel.uncalled||[]).map(n=>isFiltering?filterHierarchyTree(n,query):n).filter(Boolean);

    const appendNode=(node)=>{
      const hasChildren=(node.children||[]).length>0;
      const isOpen=hasChildren&&(isFiltering||expandedPaths.has(node.pathKey));
      const row=el('div',undefined,'cg-exp-node');
      row.setAttribute('role','treeitem');
      row.dataset.path=node.pathKey;
      row.dataset.kind=node.kind;
      if(node.level!==null&&node.level!==undefined)row.dataset.level=String(node.level);
      row.style.setProperty('--depth',String(node.depth));
      const isActivePath=Boolean(activePath&&node.pathKey===activePath);
      const isCurrentLevel=node.level!==null&&node.level===current;
      const isSelectedNode=Boolean(selectedPath&&node.pathKey===selectedPath);
      if(isActivePath)row.classList.add('is-active');
      else if(isCurrentLevel)row.classList.add('is-current');
      if(isSelectedNode)row.classList.add('is-selected');
      row.setAttribute('aria-selected',isSelectedNode?'true':'false');
      if(node.kind==='undefined')row.classList.add('is-undefined');
      if(node.kind==='veriloga')row.classList.add('is-veriloga');

      const twisty=el('button',hasChildren?(isOpen?'▾':'▸'):'','cg-exp-twisty'+(hasChildren?'':' is-leaf'));
      twisty.type='button';
      twisty.tabIndex=-1;
      if(hasChildren){
        twisty.setAttribute('aria-expanded',String(isOpen));
        twisty.setAttribute('aria-label',isOpen?'折叠子层级':'展开子层级');
        twisty.addEventListener('click',event=>{
          event.stopPropagation();
          if(expandedPaths.has(node.pathKey))expandedPaths.delete(node.pathKey);
          else expandedPaths.add(node.pathKey);
          renderExplorer();
        });
      }
      row.append(twisty);

      const labelBtn=el('button',undefined,'cg-exp-node-btn');
      labelBtn.type='button';
      const isInstanceNode=node.kind==='instance'||node.kind==='defined-elsewhere'||node.kind==='undefined'||node.kind==='veriloga';
      if(node.kind==='top'){
        labelBtn.append(el('span',node.title,'cg-exp-inst'),el('span','顶层','cg-exp-tag is-top'));
        labelBtn.title=`顶层原理图：${node.title}`;
      }else if(node.kind==='uncalled-root'){
        labelBtn.append(el('span',node.title,'cg-exp-inst'),el('span','独立','cg-exp-tag'));
        labelBtn.title=`独立子电路定义：${node.title}`;
      }else{
        labelBtn.append(el('span',node.instance,'cg-exp-inst'));
        if(node.master&&node.master!==node.instance){
          labelBtn.append(el('span',node.master,'cg-exp-master'));
        }
        if(node.kind==='veriloga'){
          labelBtn.append(el('span','VA','cg-exp-tag is-va'));
          labelBtn.title=`单击居中并选中 ${node.instance} (${node.veriloga?.moduleName||node.master})；双击查看 Verilog-A 模型`;
        }else if(node.kind==='defined-elsewhere'){
          labelBtn.append(el('span','子电路','cg-exp-tag is-top'));
          labelBtn.title=`单击居中并选中 ${node.instance}${node.master?` (${node.master})`:''}；双击打开子电路`;
        }else if(node.kind==='undefined'){
          labelBtn.append(el('span','外部','cg-exp-tag is-muted'));
          labelBtn.title=`单击居中并选中 ${node.instance}${node.master?` (${node.master})`:''}`;
        }else if(node.cycle){
          labelBtn.append(el('span','递归','cg-exp-tag is-muted'));
          labelBtn.title=`单击居中并选中 ${node.instance} (${node.master})；双击进入递归子电路`;
        }else{
          labelBtn.title=`单击居中并选中 ${node.instance} (${node.master})；双击打开子电路`;
        }
      }
      if(hasChildren&&!isOpen){
        labelBtn.append(el('span',String(node.children.length),'cg-exp-mini-count'));
      }
      if(isInstanceNode){
        labelBtn.addEventListener('click',event=>{
          if((node.kind==='instance'||node.kind==='defined-elsewhere'||node.kind==='veriloga')&&event.detail>1)return;
          focusInstanceNode(node);
        });
        if(node.kind==='instance'||node.kind==='defined-elsewhere'){
          labelBtn.addEventListener('dblclick',event=>{
            event.preventDefault();
            navigateToNode(node,{newWindow:event.shiftKey});
          });
        }else if(node.kind==='veriloga'){
          labelBtn.addEventListener('dblclick',event=>{
            event.preventDefault();
            openVerilogANode(node);
          });
        }
      }else{
        labelBtn.addEventListener('click',event=>navigateToNode(node,{newWindow:event.shiftKey}));
        if(hasChildren){
          labelBtn.addEventListener('dblclick',()=>{
            if(expandedPaths.has(node.pathKey))expandedPaths.delete(node.pathKey);
            else expandedPaths.add(node.pathKey);
            renderExplorer();
          });
        }
      }
      row.append(labelBtn);
      list.append(row);

      if(isOpen){
        for(const child of node.children)appendNode(child);
      }
    };

    if(rootFiltered)appendNode(rootFiltered);
    if(uncalledFiltered.length){
      list.append(el('div','未在顶层实例化的子电路','cg-exp-subdivider'));
      for(const node of uncalledFiltered)appendNode(node);
    }

    if(!rootFiltered&&!uncalledFiltered.length){
      list.append(el('p',isFiltering?'没有匹配的电路实例或模块。':'当前尚未打开电路原理图。','cg-exp-empty'));
    }
    section.append(list);
    return section;
  }

  function renderLibraryProjectSections(summary,vaModels,isFiltering){
    const frag=document.createDocumentFragment();
    const q=query.trim().toLowerCase();
    const matches=item=>!q||String(item.name||item.id||item.moduleName||'').toLowerCase().includes(q);

    // Top-level entries (e.g. TB_PIPE_RS9_N06, PIPE_TOP_F4_RS9_N06)
    const topItems=summary.topLevel.filter(matches);
    if(topItems.length>1||(topItems.length===1&&topItems[0].id!==summary.activeCellId)){
      const sec=el('div',undefined,'cg-exp-section');
      const head=el('div',undefined,'cg-exp-sec-head');
      head.append(el('span','项目顶层入口','cg-exp-sec-title'),el('span',String(topItems.length),'cg-exp-sec-count'));
      sec.append(head);
      const ul=el('div',undefined,'cg-exp-cell-list');
      for(const cell of topItems){
        const isCurrent=cell.id===summary.activeCellId;
        const btn=el('button',undefined,'cg-exp-cell-btn'+(isCurrent?' is-active':''));
        btn.type='button';
        btn.append(
          el('span',cell.name,'cg-exp-cell-name'),
          el('span',cell.kind==='testbench'?'测试台':'顶层 DUT','cg-exp-tag'+(isCurrent?' is-top':'')),
        );
        btn.title=isCurrent?`当前已打开：${cell.name}`:`切换到顶层原理图：${cell.name}`;
        btn.addEventListener('click',()=>{
          if(isCurrent&&doc?.levels?.length){
            navigateToNode({level:0,steps:[{level:0,via:null}]});
            return;
          }
          onOpenCell?.({library:summary.library,cell});
        });
        ul.append(btn);
      }
      sec.append(ul);
      frag.append(sec);
    }

    // Verilog-A behavioral models in this project
    const filteredVa=vaModels.filter(matches);
    if(filteredVa.length&&typeof onOpenVerilogA==='function'){
      const details=el('details',undefined,'cg-exp-fold');
      if(isFiltering)details.open=true;
      const sum=el('summary',undefined,'cg-exp-fold-head');
      sum.append(el('span','Verilog-A 行为模型','cg-exp-sec-title'),el('span',String(filteredVa.length),'cg-exp-sec-count'));
      details.append(sum);
      const ul=el('div',undefined,'cg-exp-cell-list');
      for(const model of filteredVa){
        const btn=el('button',undefined,'cg-exp-cell-btn');
        btn.type='button';
        btn.append(el('span',model.moduleName,'cg-exp-cell-name'),el('span','VA','cg-exp-tag is-va'));
        btn.title=`查看 Verilog-A 源码：${model.path}`;
        btn.addEventListener('click',()=>void onOpenVerilogA(model,{reveal:true}));
        ul.append(btn);
      }
      details.append(ul);
      frag.append(details);
    }

    // Remaining project cells (submodules / other testbenches) inside a tidy collapsible list
    const otherCells=[...summary.testbenches,...summary.submodules].filter(matches);
    if(otherCells.length){
      const details=el('details',undefined,'cg-exp-fold');
      if(isFiltering)details.open=true;
      const sum=el('summary',undefined,'cg-exp-fold-head');
      sum.append(el('span','项目内全部子单元','cg-exp-sec-title'),el('span',String(otherCells.length),'cg-exp-sec-count'));
      details.append(sum);
      const ul=el('div',undefined,'cg-exp-cell-list');
      for(const cell of otherCells){
        const isCurrent=cell.id===summary.activeCellId;
        const btn=el('button',undefined,'cg-exp-cell-btn'+(isCurrent?' is-active':''));
        btn.type='button';
        btn.append(el('span',cell.name,'cg-exp-cell-name'));
        if(cell.kind==='testbench')btn.append(el('span','TB','cg-exp-tag'));
        btn.title=`单独打开单元原理图：${cell.name}`;
        btn.addEventListener('click',()=>onOpenCell?.({library:summary.library,cell}));
        ul.append(btn);
      }
      details.append(ul);
      frag.append(details);
    }

    return frag;
  }

  function renderExplorer(){
    if(disposed)return;
    const state=getProjectState()||{};
    const online=Boolean(isRemoteLibraryConnected?.());
    libDot.hidden=!online;
    libIconBtn.classList.toggle('is-online',online);
    libIconBtn.title=online
      ? '打开 Library Manager（本地电路库 · 远端服务器库已连接 · 导入本地网表）'
      : '打开 Library Manager（本地电路库 · 远端服务器库 · 导入本地网表）';
    if(doc!==lastDocRef){
      const sameDocumentPath=Boolean(doc?.path&&doc.path===lastDocPath);
      docVersion++;
      lastDocRef=doc;
      lastDocPath=doc?.path||null;
      if(!sameDocumentPath){
        expandedPaths.clear();
        expandedPaths.add('0');
      }
      syncDiagnosticsFold();
    }
    const summary=buildProjectExplorerSummary({...state,doc});
    titleText.textContent=summary.title;
    titleText.title=summary.title;
    badgeText.textContent=summary.badge;
    subtitleText.textContent=summary.subtitle;
    subtitleText.hidden=!summary.subtitle||summary.subtitle===summary.title;

    const activePath=activeTreePath();
    ensureAncestorsExpanded(activePath);

    const vaModels=collectProjectVerilogA(state);
    const isFiltering=Boolean(query.trim());
    const structureKey=JSON.stringify([
      docVersion,
      query,
      isFiltering?null:[...expandedPaths].sort(),
      summary.kind,
      summary.library?.id||'',
      summary.activeCellId||'',
      summary.topLevel.map(c=>c.id),
      summary.testbenches.map(c=>c.id),
      summary.submodules.map(c=>c.id),
      vaModels.map(m=>`${m.moduleName}:${m.path||''}`),
    ]);
    if(structureKey===lastStructureKey&&scrollBody.childElementCount>0){
      syncTreeRowStates(activePath);
      return;
    }
    lastStructureKey=structureKey;

    const treeModel=buildCircuitHierarchyTree(doc,{
      uncalled:doc?uncalledRoots():[],
      resolveVerilogA,
      resolveHostLevel:localLevel,
      outlineNodes:doc?levelTree()?.nodes||null:null,
    });
    const totalSearchable=treeModel.totalLevels+treeModel.totalInstances+summary.submodules.length+vaModels.length;
    searchWrap.hidden=totalSearchable<=4&&!query;

    const selectedPath=resolveSelectedTreePath(doc,activePath,current,selected);
    scrollBody.replaceChildren();
    scrollBody.append(renderTreeSection(treeModel,activePath,selectedPath,isFiltering));
    if(summary.kind==='library'||vaModels.length){
      scrollBody.append(renderLibraryProjectSections(summary,vaModels,isFiltering));
    }
  }

  // Keep explorer synced with schematic navigation, selection, library switching, and RNL rebuilds
  let refreshFrame=0;
  const scheduleRefresh=()=>{
    if(disposed||refreshFrame)return;
    refreshFrame=requestAnimationFrame(()=>{refreshFrame=0;renderExplorer();});
  };
  let selectionFrame=0;
  const onSelectionEvent=()=>{
    if(disposed||selectionFrame)return;
    selectionFrame=requestAnimationFrame(()=>{
      selectionFrame=0;
      if(!disposed)syncTreeRowStates(activeTreePath());
    });
  };
  const onViewerEvent=()=>{syncCommentsTabBtn();scheduleRefresh();};
  window.addEventListener('viewer-navigate',onViewerEvent);
  window.addEventListener('viewer-selection',onSelectionEvent);
  window.addEventListener('library-shown',onViewerEvent);
  window.addEventListener('document-shown',syncCommentsTabBtn);
  window.addEventListener('viewer-level',syncCommentsTabBtn);
  window.addEventListener('comments-changed',syncCommentsTabBtn);
  window.addEventListener('studio-commands-changed',syncCommentsTabBtn);
  const paneObserver=paneComments?new MutationObserver(syncCommentsTabBtn):null;
  if(paneComments&&paneObserver)paneObserver.observe(paneComments,{attributes:true,attributeFilter:['hidden']});
  const hierarchyPane=document.getElementById('pane-hierarchy');
  const onHierarchyClick=event=>{
    if(app.classList.contains('cg-showing-veriloga')&&event.target?.closest?.('[role="treeitem"],.tree-row,button')){
      onOpenSchematic?.();
    }
  };
  hierarchyPane?.addEventListener('click',onHierarchyClick);
  const levelPathEl=document.getElementById('level-path');
  const pathObserver=levelPathEl?new MutationObserver(scheduleRefresh):null;
  if(levelPathEl&&pathObserver)pathObserver.observe(levelPathEl,{childList:true,subtree:true,characterData:true});

  renderExplorer();
  syncDiagnosticsFold();

  return {
    refresh(){syncDiagnosticsFold();scheduleRefresh();},
    setWidth(px,{persist=false}={}){return applyWidth(px,{persist});},
    destroy(){
      disposed=true;
      if(refreshFrame)cancelAnimationFrame(refreshFrame);
      if(selectionFrame)cancelAnimationFrame(selectionFrame);
      appResizeObserver.disconnect();
      pathObserver?.disconnect();
      paneObserver?.disconnect();
      hierarchyPane?.removeEventListener('click',onHierarchyClick);
      window.removeEventListener('viewer-navigate',onViewerEvent);
      window.removeEventListener('viewer-selection',onSelectionEvent);
      window.removeEventListener('library-shown',onViewerEvent);
      window.removeEventListener('document-shown',syncCommentsTabBtn);
      window.removeEventListener('viewer-level',syncCommentsTabBtn);
      window.removeEventListener('comments-changed',syncCommentsTabBtn);
      window.removeEventListener('studio-commands-changed',syncCommentsTabBtn);
      vsplit.removeEventListener('dblclick',onSplitterDoubleClick);
      vsplit.removeEventListener('pointerup',onSplitterPointerUp);
      vsplit.removeEventListener('pointercancel',onSplitterPointerUp);
      sidebar.classList.remove('cg-sidebar-clean');
      libIconBtn.remove();
      commentsTabBtn.remove();
      explorer.remove();
      for(const node of [...hiddenPool.children])paneFiles.append(node);
      hiddenPool.remove();
      if(oldEntry)oldEntry.hidden=false;
    },
  };
}
