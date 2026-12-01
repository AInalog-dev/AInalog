// Pure source-snapshot resolver and patcher for multi-file RNL documents.
// Handles relative Document.files[].path values (via sourcePath) and library alias closures
// so schematic edits apply reliably to both top-level cells and descended subcircuits.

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
    for(const [k,v] of Object.entries(baseSource.snapshot))snap[k]=v;
  }
  if(doc?.files){
    for(const f of doc.files){
      if(!f||typeof f.text!=='string')continue;
      const p=resolveDocFilePath(doc,f);
      if(p&&!Object.hasOwn(snap,p))snap[p]=f.text;
    }
  }

  const updateKeys=new Set([resolved,canonical]);
  if(fileIndex===0&&baseSource?.path)updateKeys.add(baseSource.path);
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
  return {nextSource,resolvedPath:resolved,canonicalPath:canonical,updatedKeys:[...updateKeys]};
}

const _stubCache=new Map();

/**
 * Strip an unedited Spectre/SPICE file down to its simulator directive and subcircuit
 * interface declarations (subckt header + ends) so a local single-file rebuild resolves
 * subcircuit instances without re-parsing hundreds of KiB of unchanged child internals.
 */
export function stubNetlistForFastBuild(text){
  if(typeof text!=='string'||!text)return '';
  const cached=_stubCache.get(text);
  if(cached!==undefined)return cached;
  const lines=text.split(/\r?\n/);
  const out=[];
  let inSubckt=false,cont=false;
  for(const line of lines){
    if(cont){
      out.push(line);
      cont=/\\\s*$/.test(line);
      continue;
    }
    if(/^\s*simulator\s+lang\s*=/i.test(line)){out.push(line);continue;}
    if(/^\s*(?:inline\s+)?subckt\s+\S+/i.test(line)||/^\s*\.subckt\s+\S+/i.test(line)){
      inSubckt=true;
      out.push(line);
      cont=/\\\s*$/.test(line);
      continue;
    }
    if(inSubckt&&(/^\s*ends\b/i.test(line)||/^\s*\.ends\b/i.test(line))){
      out.push(line);
      inSubckt=false;
      continue;
    }
  }
  const stub=out.length?out.join('\n')+'\n':'';
  if(_stubCache.size>256)_stubCache.clear();
  _stubCache.set(text,stub);
  return stub;
}

/**
 * Construct a minimal single-entry source for fast local canvas updates in large multi-file
 * projects: keeps the edited file and .rnl packages verbatim while replacing all other
 * netlist files with compact subcircuit interface stubs.
 */
export function buildFocusedSource(nextSource,{entryPath,nextText,updatedKeys=[]}={}){
  if(!nextSource||!entryPath||typeof nextText!=='string')return null;
  const snap=nextSource.snapshot;
  if(!snap||typeof snap!=='object')return null;
  const keepExact=new Set([entryPath,...updatedKeys]);
  const focusedSnap=Object.create(null);
  focusedSnap[entryPath]=nextText;
  for(const [k,v] of Object.entries(snap)){
    if(typeof v!=='string')continue;
    if(keepExact.has(k)){
      focusedSnap[k]=nextText;
    }else if(k.endsWith('.rnl')){
      focusedSnap[k]=v;
    }else{
      focusedSnap[k]=stubNetlistForFastBuild(v);
    }
  }
  return {
    name:entryPath.split('/').pop()||nextSource.name||'circuit.scs',
    path:entryPath,
    readonly:true,
    snapshot:focusedSnap,
    pool:nextSource.pool,
    external:nextSource.external,
    open:async()=>({path:entryPath,text:focusedSnap[entryPath]}),
    read:async requested=>Object.hasOwn(focusedSnap,requested)?focusedSnap[requested]:null,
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

  const nextSpans=(baseDoc.spans||[]).filter(s=>s?.file!==fileIndex);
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
