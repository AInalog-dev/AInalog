// Virtual source tree for the RNL core. Only the projection may mask duplicate
// definitions. Editors, undo, Git and synchronization operate on rawSnapshot.
import {sha256} from '../core.js';
import {isLegacyStdPackagePath,upgradeRnlFiles03To04} from '../../../modules/schematic/rnl-compat-upgrade.js';

const include=/^(\s*(?:\.?include|\.inc|ahdl_include|`include)\s+["']?)([^"'\s]+)([^\r\n]*)\r?$/i;
// Only files declared in the catalog can extend a published view.
export function directPaths(path,text){
  const refs=[];
  for(const line of text.split('\n')){
    const m=include.exec(line);
    if(m)refs.push(m[2]);
    for(const match of line.matchAll(/@USE-PACKAGE\b[^)]*\bpath\s*=\s*"([^"]+)"/gi))refs.push(match[1]);
  }
  return refs.filter(ref=>!(/^[/$~]|^[a-z]:/i.test(ref))).map(ref=>normalize(directory(path)+ref));
}

const sub=/^\s*\.?subckt\s+(\S+)([^\r\n]*)/gim;
const normalize=path=>{
  const out=[];
  for(const part of path.split('/')){
    if(part==='..'){
      if(!out.length)throw Error('引用超出工程目录 '+path);
      out.pop();
    }else if(part&&part!=='.')out.push(part);
  }
  return '/'+out.join('/');
};
const directory=p=>p.slice(0,p.lastIndexOf('/')+1);
export function relativeReference(owner,target){
  const from=directory(owner).split('/').filter(Boolean),to=target.split('/').filter(Boolean);
  while(from.length&&from[0]===to[0]){from.shift();to.shift();}
  return '../'.repeat(from.length)+to.join('/');
}

export function definition(text){
  const declarations=[...text.replace(/\\\r?\n\s*/g,' ').replace(/\r?\n\s*\+\s*/g,' ').matchAll(sub)];
  if(declarations.length>1)throw Error('受管原理图每个文件只能定义一个 Cell。请分别提供子电路文件。');
  if(!declarations.length)return null;
  const [,name,tail]=declarations[0];
  const ports=tail.split(/\/\/|\bparams:|\s+\S+=/i)[0].replace(/[()]/g,' ').trim().split(/\s+/).filter(Boolean);
  return {name,ports};
}

export function projectSource(source){
  const raw=source.rawSnapshot||source.snapshot;
  if(!raw||!raw[source.path])return source;
  const paths=new Set();
  for(const path of Object.keys(raw)){
    const key=path.toLowerCase();
    if(paths.has(key)||normalize(path)!==path||path.includes('\\'))throw Error('非法或冲突的电路文件路径 '+path);
    paths.add(key);
  }
  const snapshot={...raw},aliases=source.aliases||{},seen=new Map(),stack=new Set(),models=new Map();
  const canonical=p=>aliases[p.slice(1)]?'/'+aliases[p.slice(1)]:p;
  function visit(path){
    if(stack.has(path)||stack.size>=96)throw Error('循环或过深的引用 '+[...stack,path].join(' → '));
    const text=raw[path];
    if(text==null)return false; // External references remain visible to the core.
    if(seen.has(path))return seen.get(path);
    stack.add(path);
    const def=definition(text);
    if(def){
      const key=def.name.toLowerCase();
      if(models.has(key)&&models.get(key)!==path)throw Error('重复子电路定义 '+def.name+' '+path);
      models.set(key,path);
    }
    let pure=Boolean(def),inside=false;
    const lines=text.split('\n');
    for(let i=0;i<lines.length;i++){
      const line=lines[i].trim();
      if(!line||/^(?:\/\/|\*)/.test(line))continue;
      if(/^\.?subckt\s/i.test(line)){inside=true;continue;}
      if(/^\.?ends(?:\s|$)/i.test(line)){inside=false;continue;}
      const m=include.exec(line);
      if(!m){
        if(!inside&&!/^simulator lang=/i.test(line))pure=false;
        continue;
      }
      if(inside||/^(?:ahdl|`)|^[/$~]/i.test(m[1].trim())||/^[/$~]/.test(m[2])||!/^["']?\s*(?:\/\/.*)?$/.test(m[3])){
        pure=false;continue;
      }
      const logical=normalize(directory(path)+m[2]),target=canonical(logical);
      const again=seen.has(target),childPure=visit(target);
      if(target!==logical&&seen.has(target)&&/^(?:\s*(?:\.?include|\.inc|ahdl_include)\s)|@USE-PACKAGE\b/im.test(raw[target])){
        lines[i]=lines[i].replace(m[1]+m[2],m[1]+relativeReference(path,target));
      }
      if(!childPure)pure=false;
      if(again&&childPure)lines[i]=(line.startsWith('.')?'*':'//')+lines[i];
      else if(again&&definition(raw[target]))throw Error('无法安全合并带有外部设置的重复定义 '+target);
    }
    snapshot[path]=lines.join('\n');
    stack.delete(path);seen.set(path,pure);
    return pure;
  }
  visit(source.path);
  for(const [key,value] of Object.entries(aliases))snapshot['/'+key]=snapshot['/'+value];
  const coreSnapshot=upgradeRnlFiles03To04(snapshot);
  const compatUpgraded=coreSnapshot!==snapshot;
  // The viewer overlays snapshot after open(). Keep every file on the same core dialect.
  return {...source,rawSnapshot:raw,maskedSnapshot:snapshot,snapshot:coreSnapshot,coreSnapshot,
    open:async()=>({path:source.path,text:coreSnapshot[source.path]}),
    read:async p=>{
      if(Object.hasOwn(coreSnapshot,p))return coreSnapshot[p];
      if(compatUpgraded&&isLegacyStdPackagePath(p))return null;
      return source.read?.(p);
    }};
}

// The transport stages the entry as input.scs. Rebase its relative imports,
// keeping canonical directories and never collapsing equal basenames.
export function wireSource(source){
  const raw=source.rawSnapshot||source.snapshot,aliases=source.aliases||{};
  const files=Object.create(null);
  let text='';
  const reachable=new Set([source.path]);
  for(const p of reachable){
    if(!Object.hasOwn(raw,p))continue;
    for(const ref of directPaths(p,raw[p])){
      const target=aliases[ref.slice(1)];
      reachable.add(target?'/'+target:ref);
    }
  }
  for(const [p,t] of Object.entries(raw)){
    if(!reachable.has(p)&&/\.(?:scs|sp|spi|spice|cir|ckt|net|cdl)$/i.test(p))continue;
    if(aliases[p.slice(1)]&&aliases[p.slice(1)]!==p.slice(1))continue;
    const out=p===source.path?'/input.scs':p;
    function rebase(ref){
      if(/^[/$~]/.test(ref))return ref;
      const logical=normalize(directory(p)+ref);
      const target=aliases[logical.slice(1)]?'/'+aliases[logical.slice(1)]:logical;
      return raw[target]===undefined?ref:relativeReference(out,target);
    }
    const body=t.split('\n').map(line=>{
      const m=include.exec(line);
      if(m)return m[1]+rebase(m[2])+m[3]+(line.endsWith('\r')?'\r':'');
      return line.replace(/(@USE-PACKAGE\b[^)]*\bpath\s*=\s*")([^"]+)/gi,(_,before,path)=>before+rebase(path));
    }).join('\n');
    if(p===source.path)text=body;
    else files[p.slice(1)]=body;
  }
  return {netlist_text:text,support_files:files};
}

export async function designHash(text,support={}){
  if(!Object.keys(support).length)return sha256(text);
  if(Object.keys(support).some(p=>p.toLowerCase()==='input.scs'))throw Error('依赖文件与仿真入口 input.scs 重名。');
  const files={...support,'input.scs':text};
  const rows=await Promise.all(Object.keys(files).sort((a,b)=>{
    const left=Array.from(a),right=Array.from(b);
    for(let i=0;i<Math.min(left.length,right.length);i++){
      const d=left[i].codePointAt(0)-right[i].codePointAt(0);
      if(d)return d;
    }
    return left.length-right.length;
  }).map(async p=>[p,await sha256(files[p])]));
  return sha256(JSON.stringify(rows));
}


// Map a synchronized entry back into its library directory. Keep existing
// aliases when a change did not touch that include.
export function restoreLibrarySource(source,text,support){
  const raw={...(source.rawSnapshot||source.snapshot)};
  const previous=wireSource(source);
  const restore=(p,t,oldWire)=>{
    if(oldWire===t)return raw[p];
    const original=new Map();
    const before=(raw[p]||'').split('\n');
    (oldWire||'').split('\n').forEach((line,i)=>{
      const m=include.exec(line);
      if(m)original.set(m[2],include.exec(before[i])?.[2]);
    });
    return t.split('\n').map(line=>{
      const m=include.exec(line);
      if(!m)return line.replace(/(@USE-PACKAGE\b[^)]*\bpath\s*=\s*")([^"]+)/gi,(_,before,path)=>
        before+(p===source.path&&Object.hasOwn(support,path)?relativeReference(p,'/'+path):path));
      const ref=original.get(m[2])||(p===source.path&&Object.hasOwn(support,m[2])?relativeReference(p,'/'+m[2]):m[2]);
      return line.replace(m[1]+m[2],m[1]+ref);
    }).join('\n');
  };
  const next={[source.path]:restore(source.path,text,previous.netlist_text)};
  for(const [path,t] of Object.entries(support))next['/'+path]=restore('/'+path,t,previous.support_files[path]);
  for(const [key,value] of Object.entries(source.aliases||{}))if(next['/'+value]!=null)next['/'+key]=next['/'+value];
  return projectSource({...source,rawSnapshot:next});
}

export function withChild(source,bundle){
  const child=bundle.source;
  const raw={...(source.rawSnapshot||source.snapshot)};
  for(const [p,t] of Object.entries(child.rawSnapshot||child.snapshot)){
    if(!Object.hasOwn(raw,p))raw[p]=t;
  }
  const aliases={...source.aliases};
  for(const [key,path] of Object.entries(child.aliases||{})){
    if(aliases[key]&&aliases[key]!==path)throw Error('引用别名冲突 '+key);
    aliases[key]=path;
  }
  const addedFiles={...bundle.manifest?.files,...source.addedFiles};
  return {...source,aliases,rawSnapshot:raw,addedFiles};
}

// Only remove include lines owned by the editor. Never remove model/PDK lines.
export function bindChild(text,owner,child,model){
  if(owner===child)throw Error('不能在 Cell 中放置自身。');
  const path=relativeReference(owner,child);
  const rows=text.split('\n');
  if(rows.some(line=>include.exec(line)?.[2]===path))return text;
  const at=rows.findIndex(line=>/^\s*(?:subckt\s|\w+\s*\()/.test(line));
  rows.splice(at<0?rows.length:at,0,'include "'+path+'" // cell-ref '+model);
  return rows.join('\n');
}

export function dropUnusedReferences(text,models){
  const keep=new Set(models);
  return text.split('\n').filter(line=>{
    const m=/^\s*include "[^"]+" \/\/ cell-ref (\S+)\s*$/.exec(line);
    return !m||keep.has(m[1]);
  }).join('\n');
}
