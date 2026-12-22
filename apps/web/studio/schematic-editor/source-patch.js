// Pure source-snapshot resolver and patcher for multi-file RNL documents.
// Handles relative Document.files[].path values (via sourcePath) and library alias closures
// so schematic edits apply reliably to both top-level cells and descended subcircuits.

import {projectSource} from '../reference-source.js';
import {isLegacyStdPackagePath,upgradeRnlFiles03To04} from '../../../../modules/schematic/rnl-compat-upgrade.js';
export function resolveDocFilePath(doc,file){
  if(!file?.path)return doc?.path||'/circuit.scs';
  const raw=String(file.path).replaceAll('\\','/');
  if(/^(?:[A-Za-z]:\/|\/|<)/.test(raw))return raw;
  const entry=String(doc?.path||'').replaceAll('\\','/');
  if(!entry||!entry.includes('/'))return '/'+raw.replace(/^\/+/,'');
  const parts=(entry.slice(0,entry.lastIndexOf('/')+1)+raw).split('/');
  const out=[];
  for(const part of parts){
    if(part==='.')continue;
    if(part==='..'&&out.length&&out.at(-1)!=='..')out.pop();
    else out.push(part);
  }
  return out.join('/');
}

export function resolveCanonicalFilePath(resolvedPath,aliases=null){
  const norm=String(resolvedPath||'').startsWith('/')?String(resolvedPath):'/'+String(resolvedPath||'').replace(/^\/+/,'');
  if(!aliases||typeof aliases!=='object')return norm;
  const rel=norm.replace(/^\/+/,'');
  if(Object.hasOwn(aliases,rel)&&typeof aliases[rel]==='string'){
    return '/'+aliases[rel].replace(/^\/+/,'');
  }
  return norm;
}

export function patchSourceSnapshot(baseSource,{
  doc=null,
  fileIndex=0,
  targetPath='',
  rawPath='',
  nextText='',
  aliases=null,
}={}){
  const effectiveAliases=aliases||baseSource?.aliases||null;
  const resolved=targetPath||(doc?.files?.[fileIndex]?resolveDocFilePath(doc,doc.files[fileIndex]):baseSource?.path||'/circuit.scs');
  const canonical=resolveCanonicalFilePath(resolved,effectiveAliases);
  const canonRel=canonical.replace(/^\/+/,'');

  const snap=Object.create(null);
  if(baseSource?.snapshot){
    for(const [k,v] of Object.entries(baseSource.rawSnapshot||baseSource.snapshot))snap[k]=v;
  }
  if(doc?.files){
    for(const f of doc.files){
      if(!f||typeof f.text!=='string')continue;
      const p=resolveDocFilePath(doc,f);
      if(p&&!Object.hasOwn(snap,p))snap[p]=f.text;
    }
  }

  const updateKeys=new Set([resolved,canonical]);
  if(!targetPath&&fileIndex===0&&baseSource?.path)updateKeys.add(baseSource.path);
  if(effectiveAliases&&typeof effectiveAliases==='object'){
    for(const [logical,target] of Object.entries(effectiveAliases)){
      if(typeof target==='string'&&target.replace(/^\/+/,'')===canonRel){
        updateKeys.add('/'+logical.replace(/^\/+/,''));
      }
    }
  }
  if(rawPath&&Object.hasOwn(snap,rawPath))updateKeys.add(rawPath);
  const relResolved=resolved.replace(/^\/+/,'');
  if(Object.hasOwn(snap,relResolved))updateKeys.add(relResolved);

  for(const k of updateKeys)snap[k]=nextText;

  const filesMap=new Map();
  if(baseSource?.files instanceof Map){
    for(const [k,v] of baseSource.files.entries())filesMap.set(k,v);
  }
  for(const [k,v] of Object.entries(snap)){
    if(updateKeys.has(k)||!filesMap.has(k)){
      filesMap.set(k,()=>new Blob([v],{type:'text/plain'}));
    }
  }

  const entryPath=baseSource?.path||doc?.path||resolved;
  const entryText=Object.hasOwn(snap,entryPath)?snap[entryPath]:nextText;
  const nextSource={
    ...baseSource,
    name:baseSource?.name||doc?.name||'circuit.scs',
    path:entryPath,
    aliases:effectiveAliases||undefined,
    snapshot:snap,
    files:filesMap,
    open:async()=>({path:entryPath,text:Object.hasOwn(snap,entryPath)?snap[entryPath]:entryText}),
    read:async requested=>{
      if(Object.hasOwn(snap,requested))return snap[requested];
      if(typeof baseSource?.read==='function')return baseSource.read(requested);
      return null;
    },
  };
  if(baseSource&&baseSource.text!==undefined){
    nextSource.text=entryText;
  }else{
    delete nextSource.text;
  }
  const projected=projectSource({...nextSource,rawSnapshot:snap});
  return {nextSource:projected,resolvedPath:resolved,canonicalPath:canonical,updatedKeys:[...updateKeys]};
}

const _stubCache=new Map();

function countBraceDelta(line){
  let delta=0;
  let inStr=false;
  for(let i=0;i<line.length;i++){
    const ch=line[i];
    if(inStr){
      if(ch==='\\'){i++;continue;}
      if(ch==='"')inStr=false;
      continue;
    }
    if(ch==='"'){inStr=true;continue;}
    if(ch==='{')delta++;
    else if(ch==='}')delta--;
  }
  return delta;
}

function stripRnlCommentPrefix(line){
  const m=line.match(/^\s*(?:\/\/|\*)\s?(.*)$/);
  return m?m[1]:line.trim();
}

/**
 * Strip an unedited Spectre/SPICE file down to its RNL header, simulator/include
 * directives, and subcircuit interface declarations (subckt header, external
 * `# @SET-SYMBOL` + matching `@DEFINE-SYMBOL` block, and ends) so a local
 * single-file rebuild resolves every subcircuit instance and its exact pin
 * geometry without re-parsing hundreds of KiB of unchanged child internals.
 */
export function stubNetlistForFastBuild(text,{keepIncludes=false}={}){
  if(typeof text!=='string'||!text)return '';
  const cacheKey=(keepIncludes?'1:':'0:')+text;
  const cached=_stubCache.get(cacheKey);
  if(cached!==undefined)return cached;
  const lines=text.split(/\r?\n/);
  const out=[];
  const fileSymDefs=new Map();
  let subcktDepth=0;
  let cont=false;
  let inHeader=false;
  let headerDepth=0;
  let subcktSymDefs=new Map();
  let subcktSetSymbols=[];
  let activeSymName=null;
  let activeSymLines=null;
  let activeSymDepth=0;

  const startSymbolDef=(trimmed,targetMap)=>{
    const m=trimmed.match(/^(%[A-Za-z0-9_]+)\s*=\s*@DEFINE-SYMBOL\b/);
    if(!m)return false;
    const symName=m[1];
    const clean=trimmed.replace(/;\s*$/,'');
    const delta=countBraceDelta(clean);
    if(delta<=0&&clean.includes('{')&&clean.includes('}')){
      targetMap.set(symName,[clean]);
    }else{
      activeSymName=symName;
      activeSymLines=[clean];
      activeSymDepth=delta;
    }
    return true;
  };

  for(const line of lines){
    if(cont){
      out.push(line);
      cont=/\\\s*$/.test(line);
      continue;
    }
    if(inHeader){
      out.push(line);
      headerDepth+=countBraceDelta(stripRnlCommentPrefix(line));
      if(headerDepth<=0)inHeader=false;
      continue;
    }
    if(/^\s*(?:\/\/|\*)\s*@RNL\s*\(\s*type\s*=\s*"header"\s*\)/i.test(line)){
      out.push(line);
      headerDepth=countBraceDelta(stripRnlCommentPrefix(line));
      if(headerDepth>0)inHeader=true;
      continue;
    }
    if(activeSymName){
      const content=stripRnlCommentPrefix(line);
      activeSymLines.push(content);
      activeSymDepth+=countBraceDelta(content);
      if(activeSymDepth<=0){
        const targetMap=subcktDepth>0?subcktSymDefs:fileSymDefs;
        targetMap.set(activeSymName,activeSymLines);
        activeSymName=null;
        activeSymLines=null;
        activeSymDepth=0;
      }
      continue;
    }
    if(subcktDepth===0){
      if(/^\s*(?:simulator\s+lang\s*=|global\s+\S)/i.test(line)){
        out.push(line);
        continue;
      }
      if(keepIncludes&&/^\s*(?:include|ahdl_include|\.include|\.lib)\s+\S/i.test(line)){
        out.push(line);
        cont=/\\\s*$/.test(line);
        continue;
      }
      if(/^\s*(?:\/\/|\*)/.test(line)){
        const content=stripRnlCommentPrefix(line).trim();
        startSymbolDef(content,fileSymDefs);
        continue;
      }
    }
    if(/^\s*(?:inline\s+)?subckt\s+\S+/i.test(line)||/^\s*\.subckt\s+\S+/i.test(line)){
      subcktDepth++;
      if(subcktDepth===1){
        subcktSymDefs=new Map();
        subcktSetSymbols=[];
      }
      out.push(line);
      cont=/\\\s*$/.test(line);
      continue;
    }
    if(subcktDepth>0){
      if(/^\s*ends\b/i.test(line)||/^\s*\.ends\b/i.test(line)){
        if(subcktDepth===1&&subcktSetSymbols.length){
          const emittedDefs=new Set();
          const rnlStmts=[];
          for(const sym of subcktSetSymbols){
            const defLines=subcktSymDefs.get(sym)||fileSymDefs.get(sym);
            if(!defLines)continue;
            if(!emittedDefs.has(sym)){
              emittedDefs.add(sym);
              const copy=defLines.slice();
              const last=copy.length-1;
              copy[last]=copy[last].replace(/;\s*$/,'')+';';
              for(const dl of copy)rnlStmts.push('//   '+dl);
            }
            rnlStmts.push(`//   # @SET-SYMBOL ${sym};`);
          }
          if(rnlStmts.length){
            out.push('// @RNL(author="stub") {');
            for(const stmt of rnlStmts)out.push(stmt);
            out.push('// }');
          }
        }
        out.push(line);
        subcktDepth--;
        if(subcktDepth===0){
          subcktSymDefs=new Map();
          subcktSetSymbols=[];
        }
        continue;
      }
      if(/^\s*(?:\/\/|\*)/.test(line)){
        const content=stripRnlCommentPrefix(line).trim();
        if(!startSymbolDef(content,subcktSymDefs)){
          const setM=content.match(/^#\s+@SET-SYMBOL\s+(%[A-Za-z0-9_]+)/);
          if(setM)subcktSetSymbols.push(setM[1]);
        }
      }
    }
  }
  // Ensure line 1 of a stubbed deck is never parsed as a SPICE title card
  // (which would silently swallow a leading `include "..."` or `@RNL` header).
  if(out.length&&(!/^\s*(?:\/\/|\*|simulator\s+lang\s*=)/i.test(out[0])||/^\s*(?:\/\/|\*)\s*@RNL\b/i.test(out[0]))){
    out.unshift('// RNL stub');
  }
  const stub=out.length?out.join('\n')+'\n':'';
  if(_stubCache.size>256)_stubCache.clear();
  _stubCache.set(cacheKey,stub);
  return stub;
}

/**
 * Construct a minimal project-rooted source for fast local canvas updates in large multi-file
 * projects: keeps the edited file (and its alias closure) plus .rnl packages verbatim while
 * replacing all other netlist files with compact subcircuit/symbol interface stubs that keep
 * top-level include chains intact so every child block renders with exact pin geometry.
 */
export function buildFocusedSource(nextSource,{entryPath,editedPath,nextText,updatedKeys=[]}={}){
  const targetPath=editedPath||entryPath;
  if(!nextSource||!targetPath||typeof nextText!=='string')return null;
  const snap=nextSource.snapshot;
  if(!snap||typeof snap!=='object')return null;
  const rootEntry=nextSource.path||targetPath;
  const keepExact=new Set([targetPath,...updatedKeys]);
  const focusedSnap=Object.create(null);
  focusedSnap[targetPath]=nextText;
  for(const [k,v] of Object.entries(snap)){
    if(typeof v!=='string')continue;
    if(keepExact.has(k)){
      focusedSnap[k]=nextText;
    }else if(k.endsWith('.rnl')){
      focusedSnap[k]=v;
    }else{
      focusedSnap[k]=stubNetlistForFastBuild(v,{keepIncludes:true});
    }
  }
  if(!Object.hasOwn(focusedSnap,rootEntry)){
    focusedSnap[rootEntry]=keepExact.has(rootEntry)?nextText:'';
  }
  const coreSnap=upgradeRnlFiles03To04(focusedSnap);
  const compatUpgraded=coreSnap!==focusedSnap;
  return {
    name:rootEntry.split('/').pop()||nextSource.name||'circuit.scs',
    path:rootEntry,
    readonly:true,
    snapshot:focusedSnap,
    coreSnapshot:coreSnap,
    pool:nextSource.pool,
    external:nextSource.external,
    open:async()=>({path:rootEntry,text:coreSnap[rootEntry]}),
    read:async requested=>{
      if(Object.hasOwn(coreSnap,requested))return coreSnap[requested];
      if(compatUpgraded&&isLegacyStdPackagePath(requested))return null;
      return null;
    },
  };
}

/**
 * Splice a fast single-file build result into an existing multi-file Document for the
 * currently displayed level, preserving all other levels, hierarchy links, and file buffers.
 */
export function spliceLocalLevel(baseDoc,localDoc,{levelIndex=0,fileIndex=0,nextText=''}={}){
  if(!baseDoc||!localDoc||!Array.isArray(baseDoc.levels)||!Array.isArray(localDoc.levels))return null;
  const baseLv=baseDoc.levels[levelIndex];
  if(!baseLv)return null;
  const localLv=localDoc.levels.find(l=>l.title===baseLv.title&&l.kind===baseLv.kind)
    ||(levelIndex===0?localDoc.levels[0]:localDoc.levels.find(l=>l.title===baseLv.title));
  if(!localLv)return null;

  const baseHost=baseLv.host;
  const localHost=localLv.host;

  // Map existing subcircuit descent targets (`opens`) by instance name so double-click
  // descent keeps working immediately before the background full-project sync completes.
  const prevOpensByInst=new Map();
  for(const obj of baseDoc.objects||[]){
    if(obj&&obj.level===baseHost&&obj.kind==='instance'&&obj.opens!=null){
      prevOpensByInst.set(obj.name,obj.opens);
    }
  }
  const levelIdxByTitle=new Map();
  baseDoc.levels.forEach((lv,idx)=>{
    if(lv?.kind==='subckt'&&lv.title&&!levelIdxByTitle.has(lv.title))levelIdxByTitle.set(lv.title,idx);
  });

  // Keep existing objects outside this level intact at their original indices so other levels'
  // hit indices remain 100% valid; append freshly built objects for this level.
  const nextObjects=Array.isArray(baseDoc.objects)?baseDoc.objects.slice():[];
  const idMap=new Map();
  const localObjects=Array.isArray(localDoc.objects)?localDoc.objects:[];
  for(let localId=0;localId<localObjects.length;localId++){
    const obj=localObjects[localId];
    if(!obj||obj.level!==localHost)continue;
    const newId=nextObjects.length;
    idMap.set(localId,newId);
    let opens=obj.opens;
    if(obj.kind==='instance'){
      if(prevOpensByInst.has(obj.name)){
        opens=prevOpensByInst.get(obj.name);
      }else if(obj.opens!=null){
        const targetTitle=localDoc.levels[obj.opens]?.title;
        opens=targetTitle&&levelIdxByTitle.has(targetTitle)?levelIdxByTitle.get(targetTitle):null;
      }else{
        opens=null;
      }
    }else if(opens!=null&&baseLv.kind==='file'){
      opens=null;
    }
    const remappedLines=Array.isArray(obj.lines)?[fileIndex,obj.lines[1],obj.lines[2]]:obj.lines;
    nextObjects.push({...obj,level:baseHost,lines:remappedLines,opens});
  }

  const remapIds=arr=>Array.isArray(arr)?arr.map(id=>idMap.has(id)?idMap.get(id):id):arr;
  const nextHits=Array.isArray(localLv.hits)
    ? localLv.hits.map(h=>({...h,objects:remapIds(h.objects)}))
    : localLv.hits;
  const nextUsages=Array.isArray(localLv.usages)
    ? localLv.usages.map(u=>({...u,object:idMap.has(u.object)?idMap.get(u.object):u.object}))
    : localLv.usages;
  const nextCurrents=Array.isArray(localLv.currents)
    ? localLv.currents.map(c=>({...c,object:idMap.has(c.object)?idMap.get(c.object):c.object}))
    : localLv.currents;
  const nextUnplaced=Array.isArray(localLv.unplaced)
    ? localLv.unplaced.map(u=>({...u,object:idMap.has(u.object)?idMap.get(u.object):u.object}))
    : localLv.unplaced;

  const remappedLvLines=Array.isArray(localLv.lines)?[fileIndex,localLv.lines[1],localLv.lines[2]]:baseLv.lines;
  const splicedLv={
    ...baseLv,
    svg:localLv.svg,
    scale:localLv.scale,
    empty:localLv.empty,
    status:localLv.status,
    lines:remappedLvLines,
    hits:nextHits,
    usages:nextUsages,
    currents:nextCurrents,
    unplaced:nextUnplaced,
    ports:localLv.ports??baseLv.ports,
  };

  const nextLevels=baseDoc.levels.slice();
  nextLevels[levelIndex]=splicedLv;

  const nextFiles=Array.isArray(baseDoc.files)?baseDoc.files.slice():[];
  if(nextFiles[fileIndex]){
    nextFiles[fileIndex]={...nextFiles[fileIndex],text:nextText};
  }

  const oldHostObjectIds=new Set();
  for(let i=0;i<(baseDoc.objects||[]).length;i++){
    if(baseDoc.objects[i]?.level===baseHost)oldHostObjectIds.add(i);
  }
  const nextSpans=(baseDoc.spans||[]).filter(s=>!(s?.file===fileIndex&&oldHostObjectIds.has(s.object)));
  for(const s of localDoc.spans||[]){
    if(!s||!idMap.has(s.object))continue;
    nextSpans.push({...s,object:idMap.get(s.object),file:fileIndex});
  }

  return {
    ...baseDoc,
    levels:nextLevels,
    files:nextFiles,
    objects:nextObjects,
    spans:nextSpans,
  };
}
