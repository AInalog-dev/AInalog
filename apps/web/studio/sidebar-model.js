// Pure data helpers for the schematic sidebar: width clamping and live circuit hierarchy trees.
import {classifyLibraryHierarchy,formatLibraryName} from '../library/model.js';

export const SIDEBAR_DEFAULT_WIDTH=280;
export const SIDEBAR_MIN_WIDTH=210;
export const SIDEBAR_CANVAS_MIN_WIDTH=220;
export const SIDEBAR_WIDE_TARGET=520;

export function sidebarBounds(containerWidth){
  const total=Number(containerWidth)||0;
  if(total<=0)return {min:SIDEBAR_MIN_WIDTH,max:Math.max(SIDEBAR_MIN_WIDTH,SIDEBAR_WIDE_TARGET)};
  const max=Math.max(SIDEBAR_MIN_WIDTH,Math.min(Math.round(total*0.75),Math.round(total-SIDEBAR_CANVAS_MIN_WIDTH)));
  return {min:SIDEBAR_MIN_WIDTH,max};
}

export function clampSidebarWidth(width,containerWidth){
  const {min,max}=sidebarBounds(containerWidth);
  const raw=Number.isFinite(Number(width))?Number(width):SIDEBAR_DEFAULT_WIDTH;
  return Math.round(Math.max(min,Math.min(max,raw)));
}

export function computeWideSidebarWidth(containerWidth){
  const total=Number(containerWidth)||0;
  if(total<=0)return SIDEBAR_WIDE_TARGET;
  const target=Math.min(SIDEBAR_WIDE_TARGET,Math.round(total*0.52));
  return clampSidebarWidth(Math.max(target,380),total);
}

/**
 * Build a cycle-safe hierarchical tree from the parsed RNL `doc.levels`.
 * Each node carries the exact step chain so clicking navigates with full breadcrumbs.
 */
export function buildCircuitHierarchyTree(doc,{uncalled=[],resolveVerilogA=null,resolveHostLevel=null,outlineNodes=null}={}){
  if(!doc||!Array.isArray(doc.levels)||!doc.levels.length){
    return {root:null,uncalled:[],totalLevels:0,totalInstances:0};
  }
  const levels=doc.levels;
  const hasHostIds=levels.some(lv=>Number.isInteger(lv?.host));
  const mapHostToLocal=hostIdx=>{
    if(!Number.isInteger(hostIdx))return -1;
    if(typeof resolveHostLevel==='function')return resolveHostLevel(hostIdx);
    if(hasHostIds)return levels.findIndex(lv=>lv?.host===hostIdx);
    return hostIdx>=0&&hostIdx<levels.length?hostIdx:-1;
  };
  let totalInstances=0;

  function buildNode(levelIndex,pathKey,depth,child,steps,ancestors,parentMeta=null){
    const lv=levels[levelIndex];
    const cycle=ancestors.includes(levelIndex);
    const rawChildren=cycle?[]:(Array.isArray(lv?.children)?lv.children:[]);
    const children=[];
    const nextAncestors=ancestors.concat(levelIndex);
    rawChildren.forEach((entry,idx)=>{
      totalInstances++;
      const childKey=`${pathKey}/${idx}`;
      const childParent={
        parentLevel:levelIndex,
        parentPathKey:pathKey,
        parentSteps:steps,
      };
      if(entry.level===null||entry.level===undefined){
        const va=typeof resolveVerilogA==='function'?resolveVerilogA(entry.master):null;
        const host=Number.isInteger(entry.host)?entry.host:null;
        const elsewhere=!va&&host!==null;
        children.push({
          pathKey:childKey,
          level:null,
          depth:depth+1,
          instance:entry.instance||'',
          master:entry.master||'',
          title:entry.instance||entry.master||'unknown',
          kind:va?'veriloga':(elsewhere?'defined-elsewhere':'undefined'),
          veriloga:va||null,
          host:elsewhere?host:null,
          cycle:false,
          steps:[],
          ...childParent,
          children:[],
        });
      }else{
        const nextSteps=steps.concat({level:entry.level,via:entry.instance||null});
        children.push(buildNode(entry.level,childKey,depth+1,entry,nextSteps,nextAncestors,childParent));
      }
    });
    const definedChildCount=children.filter(c=>c.level!==null||c.kind==='veriloga'||c.kind==='defined-elsewhere').length;
    return {
      pathKey,
      level:levelIndex,
      depth,
      instance:child?child.instance:null,
      master:child?child.master:null,
      title:lv?.title||(child?.master||`level-${levelIndex}`),
      kind:child?'instance':(pathKey==='0'?'top':'uncalled-root'),
      veriloga:null,
      cycle,
      steps,
      parentLevel:parentMeta?parentMeta.parentLevel:null,
      parentPathKey:parentMeta?parentMeta.parentPathKey:null,
      parentSteps:parentMeta?parentMeta.parentSteps:[],
      children,
      childCount:children.length,
      definedChildCount,
    };
  }

  const root=buildNode(0,'0',0,null,[{level:0,via:null}],[]);
  const uncalledNodes=[];
  const seenUncalled=new Set();
  for(const idx of (Array.isArray(uncalled)?uncalled:[])){
    if(!Number.isInteger(idx)||idx<=0||seenUncalled.has(idx))continue;
    seenUncalled.add(idx);
    const localIdx=mapHostToLocal(idx);
    if(Number.isInteger(localIdx)&&localIdx>0&&localIdx<levels.length){
      uncalledNodes.push(buildNode(localIdx,`r${idx}`,0,null,[{level:localIdx,via:null}],[]));
    }else if(outlineNodes&&outlineNodes[idx]){
      const outNode=outlineNodes[idx];
      if(outNode.module)continue;
      const title=outNode.title||`level-${idx}`;
      uncalledNodes.push({
        pathKey:`r${idx}`,
        level:null,
        host:idx,
        depth:0,
        instance:null,
        master:title,
        title,
        kind:'defined-elsewhere',
        veriloga:null,
        cycle:false,
        steps:[],
        parentLevel:null,
        parentPathKey:null,
        parentSteps:[],
        children:[],
        childCount:0,
        definedChildCount:0,
      });
    }
  }

  return {
    root,
    uncalled:uncalledNodes,
    totalLevels:levels.length,
    totalInstances,
  };
}

/**
 * Filter a hierarchy tree by substring on instance/master/title while keeping ancestor paths.
 */
export function filterHierarchyTree(node,query){
  if(!node)return null;
  const q=String(query||'').trim().toLowerCase();
  if(!q)return node;
  const hay=[node.instance,node.master,node.title,node.veriloga?.moduleName].filter(Boolean).join(' ').toLowerCase();
  const selfMatch=hay.includes(q);
  const keptChildren=[];
  for(const child of node.children||[]){
    const matched=filterHierarchyTree(child,q);
    if(matched)keptChildren.push(matched);
  }
  if(!selfMatch&&!keptChildren.length)return null;
  return {...node,children:keptChildren,matched:selfMatch};
}

/**
 * Derive current project overview + categorized library cells for the sidebar explorer.
 */
export function buildProjectExplorerSummary({activeLibrary=null,importedProject=null,doc=null,isReference=false}={}){
  if(activeLibrary?.library){
    const lib=activeLibrary.library;
    const h=classifyLibraryHierarchy(lib);
    return {
      kind:'library',
      title:formatLibraryName(lib),
      subtitle:activeLibrary.cell?.name||doc?.levels?.[0]?.title||'',
      badge:activeLibrary.origin==='working'?'本机库':'项目库',
      library:lib,
      activeCellId:activeLibrary.cell?.id||null,
      topLevel:h.topLevel,
      testbenches:h.testbenches,
      submodules:h.submodules,
      fileCountById:h.fileCountById,
    };
  }
  if(importedProject){
    return {
      kind:'imported',
      title:importedProject.name||importedProject.fileName||'已导入电路',
      subtitle:importedProject.fileName||doc?.levels?.[0]?.title||'',
      badge:importedProject.origin==='ssh'?'SSH 导入':'本地导入',
      supportCount:importedProject.supportCount||0,
      library:null,
      activeCellId:null,
      topLevel:[],
      testbenches:[],
      submodules:[],
      fileCountById:new Map(),
    };
  }
  if(isReference||doc?.path==='/five-t-ota.scs'||doc?.path==='/circuitgit-demo.scs'){
    return {
      kind:'reference',
      title:'5T-OTA · 五管跨导运放',
      subtitle:'five-t-ota.scs',
      badge:'ngspice 实跑',
      library:null,
      activeCellId:null,
      topLevel:[],
      testbenches:[],
      submodules:[],
      fileCountById:new Map(),
    };
  }
  return {
    kind:'document',
    title:doc?.name||doc?.levels?.[0]?.title||'当前电路',
    subtitle:doc?.path||'',
    badge:'当前网表',
    library:null,
    activeCellId:null,
    topLevel:[],
    testbenches:[],
    submodules:[],
    fileCountById:new Map(),
  };
}

/**
 * Resolve the index in `doc.objects` for a named instance inside `doc.levels[levelIndex]`.
 */
export function findInstanceObjectIndex(doc,levelIndex,instanceName){
  if(!doc||!Array.isArray(doc.levels)||!Array.isArray(doc.objects))return -1;
  const lv=doc.levels[levelIndex];
  const name=String(instanceName||'');
  if(!lv||!name)return -1;
  const host=lv.host;
  const exact=doc.objects.findIndex(
    obj=>obj&&obj.kind==='instance'&&obj.level===host&&obj.name===name,
  );
  if(exact>=0)return exact;
  const lower=name.toLowerCase();
  return doc.objects.findIndex(
    obj=>obj&&obj.kind==='instance'&&obj.level===host&&String(obj.name||'').toLowerCase()===lower,
  );
}

/**
 * Compute the center [cx, cy] (in SVG drawing units) of an object's symbol box on `level`.
 * Prefers `kind === "box"` hits so attached text labels do not skew centering; falls back
 * to all hits referencing the object when no box hit exists. Returns null if unplaced.
 */
export function findObjectSymbolCenter(level,objectIndex){
  if(!level||!Array.isArray(level.hits)||!Number.isInteger(objectIndex)||objectIndex<0){
    return null;
  }
  const collectPoints=hits=>hits
    .flatMap(h=>(Array.isArray(h?.points)?h.points:[]))
    .filter(pt=>Array.isArray(pt)&&pt.length>=2&&Number.isFinite(pt[0])&&Number.isFinite(pt[1]));
  const matching=level.hits.filter(h=>h&&Array.isArray(h.objects)&&h.objects.includes(objectIndex));
  const boxPoints=collectPoints(matching.filter(h=>h.kind==='box'));
  const points=boxPoints.length?boxPoints:collectPoints(matching);
  if(!points.length)return null;
  let x0=Infinity,y0=Infinity,x1=-Infinity,y1=-Infinity;
  for(const [x,y] of points){
    if(x<x0)x0=x;
    if(x>x1)x1=x;
    if(y<y0)y0=y;
    if(y>y1)y1=y;
  }
  return [(x0+x1)/2,(y0+y1)/2];
}

/**
 * Resolve the sidebar tree pathKey corresponding to the currently selected instance on `currentLevel`.
 */
export function resolveSelectedTreePath(doc,activePath,currentLevel,selectedIndex){
  if(!doc||!activePath||!Number.isInteger(currentLevel)||!Number.isInteger(selectedIndex)||selectedIndex<0){
    return null;
  }
  const lv=doc.levels?.[currentLevel];
  const obj=doc.objects?.[selectedIndex];
  if(!lv||!obj||obj.kind!=='instance'||obj.level!==lv.host)return null;
  const kids=Array.isArray(lv.children)?lv.children:[];
  let idx=kids.findIndex(c=>c&&c.instance===obj.name);
  if(idx<0){
    const lower=String(obj.name||'').toLowerCase();
    idx=kids.findIndex(c=>c&&String(c.instance||'').toLowerCase()===lower);
  }
  return idx>=0?`${activePath}/${idx}`:null;
}
