// Public, indexed text files only. No backend project registration or runtime actions.
import {isVerilogAFile,verilogaModuleBasename,indexLibraryVerilogAFiles} from './veriloga.js';

const VIEW_IDS=new Set(['schematic','symbol','veriloga','netlist','simulation','docs']);
const VIEW_KINDS=new Set(['rnl','veriloga','spectre','json','markdown']);
const CELL_KINDS=new Set(['circuit','testbench','primitive']);
export const ARCHIVED_LIBRARY_IDS=new Set(['pipetisar-research','pipesar-original']);
export const ARCHIVED_CELL_IDS=new Set(['rc-smoke']);

export const BUILTIN_FIVE_T_OTA_CELL=Object.freeze({
  id:'five-t-ota',
  name:'5T-OTA · 五管跨导运放',
  description:'0.18 µm BSIM3v3 对称五管跨导运算放大器（apps/web/demo/five-t-ota.scs），附带本机 ngspice-47 实跑 AC / TRAN / DC / CMRR / PSRR / Noise 全套波形与 Virtuoso 风格 DC 工作点标注。',
  kind:'circuit',
  directory:'apps/web/demo',
  readme:'apps/web/demo/five-t-ota.scs',
  project_id:'five-t-ota',
  requires_external_models:false,
  builtinReference:true,
  views:Object.freeze([
    Object.freeze({
      id:'schematic',
      label:'5T-OTA 原理图 (ngspice-47 实跑)',
      kind:'rnl',
      entry:'apps/web/demo/five-t-ota.scs',
      files:Object.freeze(['apps/web/demo/five-t-ota.scs','apps/web/demo/ota-results.json']),
    }),
    Object.freeze({
      id:'netlist',
      label:'RNL / Spectre 源码 (five-t-ota.scs)',
      kind:'spectre',
      entry:'apps/web/demo/five-t-ota.scs',
      files:Object.freeze(['apps/web/demo/five-t-ota.scs']),
    }),
  ]),
});

export const LIBRARY_VIEW_TYPES=Object.freeze([
  Object.freeze({id:'schematic',kind:'rnl',label:'原理图 (schematic)',defaultLabel:'Schematic',subdir:'schematic',defaultExt:'.scs',defaultFilename:cellId=>`${cellId}.scs`}),
  Object.freeze({id:'symbol',kind:'rnl',label:'符号 (symbol)',defaultLabel:'Symbol',subdir:'symbol',defaultExt:'.rnl',defaultFilename:cellId=>`${cellId}.rnl`}),
  Object.freeze({id:'veriloga',kind:'veriloga',label:'Verilog-A 行为模型 (veriloga)',defaultLabel:'Verilog-A',subdir:'veriloga',defaultExt:'.va',defaultFilename:cellId=>`${cellId}.va`}),
  Object.freeze({id:'netlist',kind:'spectre',label:'网表 (netlist)',defaultLabel:'Netlist',subdir:'netlist',defaultExt:'.scs',defaultFilename:cellId=>`${cellId}.scs`}),
  Object.freeze({id:'simulation',kind:'json',label:'仿真配置 (simulation)',defaultLabel:'Simulation',subdir:'simulation',defaultExt:'.json',defaultFilename:()=>'config.json'}),
  Object.freeze({id:'docs',kind:'markdown',label:'说明与依赖文档 (docs)',defaultLabel:'Documentation',subdir:'docs',defaultExt:'.md',defaultFilename:()=>'notes.md'}),
]);
const VIEW_TYPE_BY_ID=new Map(LIBRARY_VIEW_TYPES.map(spec=>[spec.id,spec]));

export function availableViewTypesForCell(cell){
  const rawIds=new Set((Array.isArray(cell?.views)?cell.views:[]).map(v=>v?.id).filter(Boolean));
  return LIBRARY_VIEW_TYPES.map(spec=>({...spec,exists:rawIds.has(spec.id)}));
}

export function normalizeLiveCatalog(liveCatalog,fallbackLibraries=[]){
  const fallbackByLib=new Map();
  for(const lib of Array.isArray(fallbackLibraries)?fallbackLibraries:[]){
    if(!lib?.id)continue;
    const cellMap=new Map((lib.cells||[]).map(c=>[c.id,c]));
    fallbackByLib.set(lib.id,{lib,cellMap});
  }
  const libraries=(Array.isArray(liveCatalog?.libraries)?liveCatalog.libraries:[]).map(lib=>{
    const fb=fallbackByLib.get(lib.id);
    const cells=(Array.isArray(lib.cells)?lib.cells:[]).map(cell=>{
      const fbCell=fb?.cellMap.get(cell.id);
      const directory=cell.directory||fbCell?.directory||`lib/${lib.id}/${cell.id}`;
      return {
        id:cell.id,
        name:cell.name||fbCell?.name||cell.id,
        description:cell.description??fbCell?.description??'',
        directory,
        kind:cell.kind||fbCell?.kind||'circuit',
        readme:cell.readme||fbCell?.readme||`${directory}/README.md`,
        project_id:cell.project_id!==undefined?cell.project_id:(fbCell?.project_id??null),
        requires_external_models:Boolean(cell.requires_external_models??fbCell?.requires_external_models),
        source_path:cell.source_path??fbCell?.source_path??null,
        views:Array.isArray(cell.views)?cell.views:[],
      };
    });
    return {
      id:lib.id,
      name:lib.name||fb?.lib?.name||lib.id,
      description:lib.description??fb?.lib?.description??'',
      cells,
    };
  });
  return {baseCommit:liveCatalog?.base_commit||null,libraries};
}

export function mergeLiveAndPublishedLibraries(liveLibraries=[],publishedLibraries=[]){
  const live=(Array.isArray(liveLibraries)?liveLibraries:[])
    .filter(lib=>lib&&lib.id)
    .map(lib=>({...lib,origin:'working'}));
  const liveIds=new Set(live.map(lib=>lib.id));
  const published=(Array.isArray(publishedLibraries)?publishedLibraries:[])
    .filter(lib=>lib&&lib.id&&!liveIds.has(lib.id))
    .map(lib=>({...lib,origin:'published'}));
  return [...live,...published];
}

export function buildCreateViewArgs({libraryId,cellId,viewId,baseCommit,label='',filename='',level=''}={}){
  const lid=String(libraryId||'').trim();
  const cid=String(cellId||'').trim();
  const vid=String(viewId||'').trim();
  const commit=String(baseCommit||'').trim();
  if(!lid||!cid)throw Error('请先选择目标电路库和单元。');
  const spec=VIEW_TYPE_BY_ID.get(vid);
  if(!spec)throw Error('不支持的视图类型：'+(vid||'(空)'));
  if(!commit)throw Error('缺少当前 Git 基线提交，请先刷新目录。');
  const args={library_id:lid,cell_id:cid,view_id:vid,kind:spec.kind,base_commit:commit};
  const cleanLabel=String(label||'').trim();
  if(cleanLabel)args.label=cleanLabel;
  const cleanFilename=String(filename||'').trim();
  if(cleanFilename)args.filename=cleanFilename;
  const cleanLevel=String(level||'').trim();
  if(cleanLevel){
    if(spec.kind!=='rnl')throw Error('只有 RNL 原理图或符号视图才支持设置原生层级 (level)。');
    args.level=cleanLevel;
  }
  return args;
}

export function isManifestView(cell,view){
  if(!cell||!view||view.virtualSymbol||view.virtualVerilogA)return false;
  return Array.isArray(cell.views)&&cell.views.some(v=>v?.id===view.id);
}

export function buildDeleteArgs({scope,libraryId,cellId='',viewId='',baseCommit}={}){
  const targetScope=String(scope||'').trim();
  if(!['library','cell','view'].includes(targetScope))throw Error('不支持的删除范围：'+(targetScope||'(空)'));
  const lid=String(libraryId||'').trim();
  const cid=String(cellId||'').trim();
  const vid=String(viewId||'').trim();
  const commit=String(baseCommit||'').trim();
  if(!lid)throw Error('缺少目标电路库 ID。');
  if((targetScope==='cell'||targetScope==='view')&&!cid)throw Error('缺少目标单元 ID。');
  if(targetScope==='view'&&!vid)throw Error('缺少目标视图 ID。');
  if(!commit)throw Error('缺少当前 Git 基线提交，请先刷新目录。');
  const args={library_id:lid,base_commit:commit};
  if(targetScope==='cell'||targetScope==='view')args.cell_id=cid;
  if(targetScope==='view')args.view_id=vid;
  return {operation:`delete_${targetScope}`,args};
}

export function isArchivedLibrary(library){
  const id=typeof library==='string'?library:library?.id;
  return Boolean(id&&ARCHIVED_LIBRARY_IDS.has(id));
}

export function isArchivedCell(cell){
  const id=typeof cell==='string'?cell:cell?.id;
  return Boolean(id&&ARCHIVED_CELL_IDS.has(id));
}

export function formatLibraryName(library){
  if(!library)return '';
  const id=library.id,raw=String(library.name||id||'');
  if(id==='pipetisar-real')return '1G 12-bit PIPE–TI–SAR ADC';
  if(id==='basics')return '基础示例电路';
  if(id==='pipetisar-research')return '历史研究归档 · PIPE–TI–SAR research';
  if(id==='pipesar-original')return '历史研究归档 · Original 9-bit SAR';
  return raw;
}

export function visibleLibraries(libraries,{includeArchived=false}={}){
  const list=Array.isArray(libraries)?libraries:[];
  if(includeArchived)return list;
  const primary=list.filter(lib=>!isArchivedLibrary(lib));
  return primary.length?primary:list;
}

/**
 * Prepare local/built-in libraries for Library Manager display:
 * - Injects the built-in 5T-OTA reference cell at the top of `basics` (when enabled)
 * - Hides archived legacy cells such as `rc-smoke` unless `includeArchived` is true
 *   (while keeping disk manifests & integrity hashes completely untouched).
 */
export function prepareLocalLibraries(libraries,{includeArchived=false,includeBuiltinReference=true}={}){
  const base=visibleLibraries(libraries,{includeArchived});
  return base.map(lib=>{
    const rawCells=Array.isArray(lib?.cells)?lib.cells:[];
    const filteredCells=includeArchived?rawCells:rawCells.filter(c=>!isArchivedCell(c));
    if(lib?.id==='basics'&&includeBuiltinReference&&!filteredCells.some(c=>c.id==='five-t-ota')){
      return {...lib,cells:[BUILTIN_FIVE_T_OTA_CELL,...filteredCells]};
    }
    return filteredCells.length===rawCells.length?lib:{...lib,cells:filteredCells};
  });
}

export function countArchivedLocalItems(libraries){
  const list=Array.isArray(libraries)?libraries:[];
  let libs=0,cells=0;
  for(const lib of list){
    if(isArchivedLibrary(lib))libs++;
    else cells+=(lib.cells||[]).filter(isArchivedCell).length;
  }
  return {libraries:libs,cells,total:libs+cells};
}
const text=(value,label)=>{if(typeof value!=='string'||!value.trim())throw Error(label+' 必须是非空文本。');return value;};
const object=(value,label)=>{if(!value||Array.isArray(value)||typeof value!=='object')throw Error(label+' 格式无效。');return value;};
function unique(items,key,label){const seen=new Set();for(const item of items){const value=text(item[key],label);if(seen.has(value))throw Error(label+' 重复：'+value);seen.add(value);}}
export function repositoryPath(value){
  text(value,'文件路径');
  if(!/^(lib|projects)\//.test(value)||/[\\%?#:\x00-\x1f\x7f]/.test(value)||value.split('/').some(part=>!part||part==='.'||part==='..'))throw Error('不安全的库文件路径：'+value);
  return value;
}
import {projectSource,directPaths} from '../studio/reference-source.js';
export function viewAliases(view){
  const aliases=view.aliases===undefined?{}:view.aliases;object(aliases,'源文件映射');
  if(Object.keys(aliases).length>8192)throw Error('源文件映射过大。');
  for(const [logical,canonical] of Object.entries(aliases)){
    repositoryPath(logical);repositoryPath(canonical);
    if(!view.files.includes(canonical)||view.files.includes(logical)&&logical!==canonical)throw Error('源文件映射必须指向清单中的权威文件，不能覆盖其它文件。');
  }
  return aliases;
}
function validateViewFiles(view){
  repositoryPath(view.entry);
  if(!Array.isArray(view.files)||!view.files.length||view.files.length>4096)throw Error('视图文件清单为空或过大。');view.files.forEach(repositoryPath);
  if(new Set(view.files).size!==view.files.length||!view.files.includes(view.entry))throw Error('视图文件清单重复或缺少入口。');
  return viewAliases(view);
}
export function validateCatalog(value){
  object(value,'库目录');if(value.schema!=='circuitgit.libraries.v1'||!Array.isArray(value.libraries))throw Error('库目录协议不匹配。');
  for(const item of value.libraries){object(item,'库');text(item.name,'库名称');repositoryPath(item.manifest);if(!/^lib\/[^/]+\/library\.json$/.test(item.manifest))throw Error('库清单路径无效。');}
  unique(value.libraries,'id','库 ID');return value;
}
export function validateLibrary(value,expectedId){
  object(value,'库清单');if(value.schema!=='circuitgit.library.v1'||value.id!==expectedId||!Array.isArray(value.cells))throw Error('库清单身份或协议不匹配。');text(value.name,'库名称');
  unique(value.cells,'id','单元 ID');
  for(const cell of value.cells){
    object(cell,'单元');text(cell.name,'单元名称');if(!CELL_KINDS.has(cell.kind))throw Error('单元类型不支持。');repositoryPath(cell.directory);repositoryPath(cell.readme);
    if(typeof cell.requires_external_models!=='boolean'||!(cell.project_id===null||typeof cell.project_id==='string'))throw Error('单元依赖或项目身份缺失。');
    if(!Array.isArray(cell.views))throw Error('视图清单缺失。');unique(cell.views,'id','视图 ID');
    for(const view of cell.views){
      if(!VIEW_IDS.has(view.id)||!VIEW_KINDS.has(view.kind))throw Error('视图类型不支持。');text(view.label,'视图名称');repositoryPath(view.entry);
      if(view.level!==undefined)text(view.level,'原生层级');
      validateViewFiles(view);
    }
  }
  return value;
}
export function filterLibraries(libraries,query=''){
  const q=query.trim().toLocaleLowerCase(),matches=(...parts)=>!q||parts.filter(Boolean).join(' ').toLocaleLowerCase().includes(q);
  return libraries.map(library=>{
    const all=matches(library.id,library.name,library.description);
    const cells=library.cells.map(cell=>{
      const visibleViews=displayViewsForCell(cell,{library,libraries});
      const hasDisplayMatch=visibleViews.some(v=>matches(v.id,v.label,formatViewLabel(v),v.kind,v.moduleName));
      const matchedViews=cell.views.filter(view=>all||matches(cell.id,cell.name,cell.description)||matches(view.id,view.label,formatViewLabel(view),view.kind));
      return {...cell,views:matchedViews.length||!hasDisplayMatch?matchedViews:cell.views};
    }).filter(cell=>{
      const visibleViews=displayViewsForCell(cell,{library,libraries});
      return cell.views.length||all||matches(cell.id,cell.name,cell.description)||visibleViews.some(v=>matches(v.id,v.label,formatViewLabel(v),v.kind,v.moduleName));
    });
    return {...library,cells};
  }).filter(library=>library.cells.length||matches(library.id,library.name,library.description));
}

/** Derive real Project -> Top-Level -> Sub-module hierarchy from each cell's RNL closure. */
export function classifyLibraryHierarchy(library){
  const cells=Array.isArray(library?.cells)?library.cells:[];
  const fileCountById=new Map();
  const referencedBy=new Map(cells.map(c=>[c.id,new Set()]));
  const dirEntries=cells.map(c=>({id:c.id,prefix:(c.directory||'').replace(/\/+$/,'')+'/'}));
  for(const cell of cells){
    const rnlViews=(cell.views||[]).filter(v=>v.kind==='rnl');
    const paths=new Set();
    for(const v of rnlViews){
      for(const f of v.files||[])paths.add(f);
      for(const k of Object.keys(v.aliases||{}))paths.add(k);
    }
    fileCountById.set(cell.id,paths.size);
    if(!paths.size)continue;
    for(const target of dirEntries){
      if(target.id===cell.id||target.prefix==='/')continue;
      for(const p of paths){
        if(p.startsWith(target.prefix)){referencedBy.get(target.id).add(cell.id);break;}
      }
    }
  }
  const byId=new Map(cells.map(c=>[c.id,c]));
  const maxFiles=Math.max(0,...fileCountById.values());
  const roots=new Set(cells.filter(c=>referencedBy.get(c.id).size===0).map(c=>c.id));
  // Promote direct DUT top-levels that are referenced only by root testbenches.
  const topSet=new Set(roots);
  for(const cell of cells){
    if(topSet.has(cell.id)||cell.kind!=='circuit')continue;
    const parents=[...referencedBy.get(cell.id)];
    if(parents.length>0&&parents.every(pid=>roots.has(pid)&&byId.get(pid)?.kind==='testbench')){
      if((fileCountById.get(cell.id)||0)>=8||/TOP/i.test(cell.id))topSet.add(cell.id);
    }
  }
  // In large hierarchical projects, keep small standalone helper/unit cells out of the top-level group.
  if(maxFiles>=12){
    const systemThreshold=Math.max(12,Math.floor(maxFiles*0.4));
    for(const id of [...topSet]){
      const cell=byId.get(id),files=fileCountById.get(id)||0;
      if(!cell?.project_id&&files<systemThreshold&&!/TOP/i.test(id))topSet.delete(id);
    }
  }
  const rank=(a,b)=>{
    const pa=a.project_id?1:0,pb=b.project_id?1:0;
    if(pa!==pb)return pb-pa;
    const fa=fileCountById.get(a.id)||0,fb=fileCountById.get(b.id)||0;
    if(fa!==fb)return fb-fa;
    const ta=a.kind==='testbench'?1:0,tb=b.kind==='testbench'?1:0;
    if(ta!==tb)return tb-ta;
    return String(a.name||a.id).localeCompare(String(b.name||b.id));
  };
  const topLevel=cells.filter(c=>topSet.has(c.id)).sort(rank);
  const testbenches=cells.filter(c=>!topSet.has(c.id)&&c.kind==='testbench').sort(rank);
  const submodules=cells.filter(c=>!topSet.has(c.id)&&c.kind!=='testbench').sort(rank);
  const primary=topLevel.find(c=>c.views?.some(v=>v.kind==='rnl'))||topLevel[0]||testbenches[0]||cells[0]||null;
  return {topLevel,testbenches,submodules,primary,fileCountById};
}

export function primaryProjectEntry(library){
  return classifyLibraryHierarchy(library).primary;
}

/** Human-friendly Virtuoso/EDA display labels for library views without altering manifest data. */
export function formatViewLabel(view){
  if(!view)return '';
  const id=view.id,raw=String(view.label||'');
  if(id==='schematic')return '原理图 (schematic)';
  if(id==='symbol')return view.virtualSymbol?'符号 (symbol · 内嵌于 RNL)':'符号 (symbol)';
  if(id==='veriloga'){
    const count=Array.isArray(view.files)?view.files.length:0;
    return count>1?`Verilog-A 行为模型 (veriloga · ${count} 个模块)`:'Verilog-A 行为模型 (veriloga)';
  }
  if(id==='netlist')return '网表 (netlist)';
  if(id==='simulation')return /incomplete|models/i.test(raw)?'仿真配置 (simulation · 历史输入/需外部 PDK)':'仿真配置 (simulation)';
  if(id==='docs')return '说明与依赖文档 (docs)';
  return raw||id;
}

/**
 * Expose embedded RNL `@DEFINE-SYMBOL` definitions as a `symbol` view entry for circuit cells
 * that do not already declare a standalone `symbol` view, and surface Verilog-A (`.va`/`.vams`)
 * behavioral models as a `veriloga` view without mutating archived library manifests.
 */
export function displayViewsForCell(cell,{library=null,libraries=null}={}){
  const raw=Array.isArray(cell?.views)?cell.views:[];
  const hasSymbol=raw.some(v=>v.id==='symbol');
  const hasVerilogA=raw.some(v=>v.id==='veriloga');
  const schematic=raw.find(v=>v.id==='schematic'&&v.kind==='rnl');
  let virtualVa=null;
  if(!hasVerilogA&&cell){
    const catalog=Array.isArray(libraries)&&libraries.length?libraries:(library?[library]:[]);
    if(catalog.length){
      const vaIndex=indexLibraryVerilogAFiles(catalog,library?.id||null);
      const direct=vaIndex.byKey.get(String(cell.id||'').toLowerCase())||vaIndex.byKey.get(String(cell.name||'').toLowerCase());
      if(direct){
        virtualVa={
          id:'veriloga',
          label:'Verilog-A behavioral model',
          kind:'veriloga',
          entry:direct.path,
          files:[direct.path],
          moduleName:direct.moduleName,
          sourceLibraryId:direct.libraryId,
          virtualVerilogA:true,
        };
      }
    }
    if(!virtualVa){
      const seen=new Set(),vaPaths=[];
      for(const v of raw){
        for(const f of v?.files||[]){
          if(!isVerilogAFile(f))continue;
          const key=verilogaModuleBasename(f).toLowerCase();
          if(key&&!seen.has(key)){seen.add(key);vaPaths.push(f);}
        }
      }
      if(vaPaths.length){
        virtualVa={
          id:'veriloga',
          label:'Verilog-A models',
          kind:'veriloga',
          entry:vaPaths[0],
          files:vaPaths,
          moduleName:vaPaths.length===1?verilogaModuleBasename(vaPaths[0]):null,
          virtualVerilogA:true,
        };
      }
    }
  }
  const out=[];
  let vaInserted=false;
  for(const view of raw){
    out.push(view);
    if(view===schematic&&!hasSymbol&&cell?.kind==='circuit'){
      out.push({...schematic,id:'symbol',label:'Embedded symbol',virtualSymbol:true,backingViewId:schematic.id});
    }
    if(virtualVa&&!vaInserted&&(view===schematic||view.id==='symbol')){
      out.push(virtualVa);
      vaInserted=true;
    }
  }
  if(virtualVa&&!vaInserted)out.unshift(virtualVa);
  return out;
}
async function pooled(items,task,concurrency=4){
  let index=0;const result=new Array(items.length);
  await Promise.all(Array.from({length:Math.min(items.length,concurrency)},async()=>{while(index<items.length){const i=index++;result[i]=await task(items[i],i);}}));return result;
}
export function createLibraryClient({baseURL=new URL('../library-files/',import.meta.url),fetcher=fetch,maxFileBytes=32*1024*1024,maxViewBytes=128*1024*1024}={}){
  const registered=new Set(),registeredAliases=new Map();
  const base=new URL(baseURL);if(!base.pathname.endsWith('/'))throw Error('库根路径需要以 / 结尾。');
  const urlFor=path=>new URL(repositoryPath(path).split('/').map(encodeURIComponent).join('/'),base);
  async function read(path,{signal,limit=maxFileBytes}={}){
    const response=await fetcher(urlFor(path),{signal,credentials:'omit',redirect:'error'});
    if(!response.ok)throw Error(`${path} 读取失败 (${response.status})。`);
    if(Number(response.headers?.get('content-length'))>limit)throw Error(path+' 超出读取大小限制。');
    const bytes=new Uint8Array(await response.arrayBuffer());if(bytes.byteLength>limit)throw Error(path+' 超出读取大小限制。');
    try{return {text:new TextDecoder('utf-8',{fatal:true}).decode(bytes),bytes:bytes.byteLength};}catch{throw Error(path+' 不是可读取的 UTF-8 文本。');}
  }
  async function load({signal}={}){
    const catalog=validateCatalog(JSON.parse((await read('lib/catalog.json',{signal,limit:2*1024*1024})).text));
    const results=await pooled(catalog.libraries,async item=>{try{return {library:validateLibrary(JSON.parse((await read(item.manifest,{signal,limit:8*1024*1024})).text),item.id)};}catch(error){if(signal?.aborted)throw error;return {error:{id:item.id,name:item.name,message:error.message}};}});
    registered.clear();registeredAliases.clear();
    for(const {library} of results){
      for(const cell of library?.cells||[])for(const view of cell.views){
        for(const path of view.files)registered.add(path);
        for(const [key,path] of Object.entries(view.aliases||{})){
          registeredAliases.set(key,registeredAliases.has(key)&&registeredAliases.get(key)!==path?null:path);
        }
      }
    }
    return {libraries:results.filter(x=>x.library).map(x=>x.library),errors:results.filter(x=>x.error).map(x=>x.error)};
  }
  async function loadView(view,{signal}={}){
    const aliases={...validateViewFiles(view)},paths=view.kind==='rnl'?[...view.files]:[view.entry],snapshot=Object.create(null);let bytes=0;
    await pooled(paths,async path=>{const file=await read(path,{signal});bytes+=file.bytes;if(bytes>maxViewBytes)throw Error('视图文件集合超出读取大小限制。');snapshot['/'+path]=file.text;});
    if(view.kind==='rnl'){
      const pending=new Set([view.entry]);
      for(const owner of pending){
        if(!Object.hasOwn(snapshot,'/'+owner)){
          const file=await read(owner,{signal});
          bytes+=file.bytes;
          if(bytes>maxViewBytes)throw Error('视图文件集合超出读取大小限制。');
          snapshot['/'+owner]=file.text;paths.push(owner);
        }
        for(const ref of directPaths('/'+owner,snapshot['/'+owner])){
          const logical=ref.slice(1);
          const target=aliases[logical]||registeredAliases.get(logical)||logical;
          if(!registered.has(target)&&!Object.hasOwn(snapshot,'/'+target))continue;
          if(target!==logical)aliases[logical]=target;
          pending.add(target);
        }
      }
      for(const [logical,canonical] of Object.entries(aliases))snapshot['/'+logical]=snapshot['/'+canonical];
    }
    if(signal?.aborted)throw new DOMException('已取消','AbortError');
    const path='/'+view.entry,source={name:view.entry,path,readonly:true,aliases,snapshot,files:new Map(Object.entries(snapshot).map(([path,text])=>[path,()=>new Blob([text],{type:'text/plain'})])),
      open:async()=>({path,text:snapshot[path]}),read:async requested=>{if(!Object.hasOwn(snapshot,requested))throw Error('依赖不在已发布文件清单中：'+requested);return snapshot[requested];}};
    return {source:view.kind==='rnl'?projectSource(source):source,text:snapshot[path],paths:[...paths],bytes};
  }
  return {load,loadView,urlFor};
}
