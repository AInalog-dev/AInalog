// Pure, zero-DOM RNL auto-layout preparation, dialect detection, Virtuoso/authored
// geometry guards, and Agent layout assistance prompt builder.
import {BUILTIN_DEVICES} from '../schematic-editor/catalog.js';

const GROUND_NETS=new Set(['0','gnd','gnd!','vss!']);
const SPECTRE_BUILTIN_MODELS=new Set([
  'resistor','capacitor','inductor','vsource','isource','diode','vcvs','vccs','ccvs','cccs',
  'iprobe','port','switch','relay','tline','xfmr','balun','nmos','pmos','mos','bsim4','bsim3',
  'bsimcmg','npn','pnp','jfet',
]);
const SPECTRE_SKIP_KW=new Set([
  'simulator','global','parameters','include','ahdl_include','section','endsection',
  'model','subckt','ends','options','save','saveoptions','simulatoroptions','tran',
  'dc','ac','stb','noise','pss','pac','pnoise','sp','hb','envlp','info','alter',
  'ic','nodeset','statistics','process','mismatch','real','int','string','end',
]);
const SPICE_SKIP_DOT=new Set([
  '.title','.end','.ends','.subckt','.model','.param','.params','.include','.inc','.lib',
  '.option','.options','.tran','.dc','.ac','.op','.noise','.tf','.sens','.pz','.pz',
  '.print','.plot','.probe','.save','.meas','.measure','.ic','.nodeset','.global',
  '.temp','.step','.alter','.control','.endc','.func','.csparam','.data','.enddata',
]);

const BY_ID=new Map(BUILTIN_DEVICES.map(d=>[d.id,d]));

function stripInlineCommentPrefix(symbolDef,commentPrefix){
  return symbolDef
    .split('\n')
    .map((line,idx)=>{
      const body=idx===0?line:line.replace(/^\s*\/\/\s?/,'');
      return `${commentPrefix}  ${body}`;
    })
    .join('\n');
}

function rnlQuote(name){
  return '"'+String(name).replace(/\\/g,'\\\\').replace(/"/g,'\\"')+'"';
}

function countBraces(line){
  let delta=0,inStr=false;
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

/** Detect Spectre vs SPICE dialect from file extension and netlist directives. */
export function detectNetlistDialect(fileName='',text=''){
  const src=String(text||'');
  if(/^\s*simulator\s+lang\s*=\s*spectre\b/im.test(src))return 'spectre';
  if(/^\s*simulator\s+lang\s*=\s*spice\b/im.test(src))return 'spice';
  const low=String(fileName||'').toLowerCase();
  if(low.endsWith('.scs'))return 'spectre';
  if(/\.(?:sp|spi|spice|cir|ckt|cdl|net)$/.test(low)){
    // Some .net/.cir files still use Spectre `subckt` syntax
    if(/^\s*(?:inline\s+)?subckt\s+\S/im.test(src)&&!/^\s*\.subckt\s+\S/im.test(src))return 'spectre';
    return 'spice';
  }
  if(/^\s*\.(?:subckt|model|tran|dc|ac|op|end)\b/im.test(src))return 'spice';
  return 'spectre';
}

/**
 * Return true when the source already carries authored or Virtuoso-extracted RNL
 * placement/wiring geometry so automatic layout NEVER overwrites real schematic coordinates.
 */
export function hasAuthoredRnlGeometry(text=''){
  const src=String(text||'');
  if(!src.includes('@RNL'))return false;
  if(/@RNL\([^)]*author\s*=\s*"(?:spiceowl-virtuoso|rnl-virtuoso)"/i.test(src))return true;
  // Strip any previously auto-generated solver / chipdock-autolayout blocks before checking
  const cleaned=stripGeneratedAutoLayoutBlocks(src);
  if(/@PLACE\s*\(/.test(cleaned))return true;
  if(/@WIRE\b/.test(cleaned))return true;
  return false;
}

/**
 * Return true when an opened RNL Document is a plain/unplaced netlist that needs
 * automatic layout (never true when authored or Virtuoso coordinates already exist).
 */
export function needsAutoLayout(doc,text=''){
  if(!doc||doc.failed||!Array.isArray(doc.levels)||!doc.levels.length)return false;
  if(hasAuthoredRnlGeometry(text))return false;
  const hasInstances=Array.isArray(doc.objects)&&doc.objects.some(o=>o&&o.kind==='instance');
  if(!hasInstances)return false;
  const anyEmpty=doc.levels.some(lv=>lv&&lv.empty);
  if(anyEmpty)return true;
  const anyUnplacedInstance=doc.levels.some(lv=>{
    if(!lv||!Array.isArray(lv.unplaced)||!lv.unplaced.length)return false;
    return lv.unplaced.some(u=>{
      const obj=doc.objects?.[u?.object];
      return obj&&obj.kind==='instance';
    });
  });
  return anyUnplacedInstance;
}

/**
 * Remove prior `author="chipdock-autolayout"` or `type="generated", ... author="rnl-solver..."`
 * RNL blocks so re-running auto-layout with new settings is clean and idempotent.
 */
export function stripGeneratedAutoLayoutBlocks(text=''){
  const lines=String(text||'').split(/\r?\n/);
  const out=[];
  let skipping=false;
  let depth=0;
  for(const line of lines){
    if(skipping){
      const content=line.replace(/^\s*(?:\/\/|\*)\s?/,'');
      depth+=countBraces(content);
      if(depth<=0){skipping=false;depth=0;}
      continue;
    }
    if(/^\s*(?:\/\/|\*)\s*@RNL\s*\([^)]*(?:author\s*=\s*"chipdock-autolayout"|type\s*=\s*"generated"[^)]*author\s*=\s*"rnl-solver|author\s*=\s*"rnl-solver[^)]*type\s*=\s*"generated")/i.test(line)){
      const content=line.replace(/^\s*(?:\/\/|\*)\s?/,'');
      depth=countBraces(content);
      if(depth>0)skipping=true;
      continue;
    }
    out.push(line);
  }
  return out.join('\n');
}

function inferCustomDeviceSymbolId(model,nodeCount,instName,declaredSubckts,declaredModels,dialect){
  if(!model)return null;
  if(declaredSubckts.has(model)||declaredSubckts.has(model.toLowerCase()))return null;
  const low=model.toLowerCase();
  if(dialect==='spectre'&&SPECTRE_BUILTIN_MODELS.has(low))return null;
  // In SPICE, if a MOSFET model is declared via `.model`, rnl-std handles its symbol natively.
  // Without `.model`, SPICE M-devices with `nmos`/`pmos` or PDK names need an explicit symbol.
  if(dialect==='spice'&&declaredModels.has(low))return null;
  if(nodeCount===4){
    if(/^(?:p(?:ch|mos|fet)|.*_p(?:fet|mos|ch)(?:_|$)|pfet|pmos)/i.test(low))return 'pmos';
    if(/^(?:n(?:ch|mos|fet)|.*_n(?:fet|mos|ch)(?:_|$)|nfet|nmos)/i.test(low))return 'nmos';
    if(/^mp/i.test(instName))return 'pmos';
    if(/^m[n0-9_]/i.test(instName)&&/mos|fet|ch|bsim|lv|hv|svt|ulvt|lvt/i.test(low))return 'nmos';
  }
  if(nodeCount===2){
    if(/^(?:cfmom|cmom|cmim|mimcap|ncap|pcap|varactor|cap_)/i.test(low))return 'capacitor';
    if(/^(?:rppoly|rnpoly|rm[0-9]|rnod|rpod|res_)/i.test(low))return 'resistor';
    if(/^(?:ind_|spiral_ind|l_)/i.test(low))return 'inductor';
  }
  return null;
}

function joinLogicalLines(rawLines,dialect){
  const out=[];
  let i=0;
  while(i<rawLines.length){
    const line=rawLines[i];
    const trimmed=line.trim();
    if(!trimmed||trimmed.startsWith('//')||(dialect==='spice'&&trimmed.startsWith('*'))||(i===0&&dialect==='spice')){
      out.push({start:i,end:i,text:line,isComment:true});
      i++;
      continue;
    }
    let start=i;
    let buf=line;
    if(dialect==='spectre'){
      while(buf.trimEnd().endsWith('\\')&&i+1<rawLines.length){
        buf=buf.trimEnd().slice(0,-1)+' '+rawLines[i+1].trimStart();
        i++;
      }
      while(i+1<rawLines.length&&/^\s*\+/.test(rawLines[i+1])){
        buf+=' '+rawLines[i+1].replace(/^\s*\+\s?/,'');
        i++;
      }
    }else{
      while(i+1<rawLines.length&&/^\s*\+/.test(rawLines[i+1])){
        buf+=' '+rawLines[i+1].replace(/^\s*\+\s?/,'');
        i++;
      }
    }
    out.push({start,end:i,text:buf,isComment:false});
    i++;
  }
  return out;
}

function parseSpiceInstance(line){
  const clean=line.replace(/\$[^$]*$/,'').replace(/;.*$/,'').trim();
  if(!clean||clean.startsWith('.')||clean.startsWith('*'))return null;
  const tokens=clean.split(/\s+/);
  if(tokens.length<3)return null;
  const name=tokens[0];
  const ch=name[0].toUpperCase();
  // Strip key=value parameter tokens from the right
  const positional=[];
  for(let i=1;i<tokens.length;i++){
    if(tokens[i].includes('='))break;
    positional.push(tokens[i]);
  }
  if(positional.length<2)return null;
  if(ch==='R'||ch==='C'||ch==='L'||ch==='V'||ch==='I'||ch==='D'){
    return {name,nets:positional.slice(0,2),model:positional[2]||ch.toLowerCase()};
  }
  if(ch==='M'){
    if(positional.length<5)return null;
    return {name,nets:positional.slice(0,4),model:positional[4]};
  }
  if(ch==='Q'||ch==='J'){
    if(positional.length<4)return null;
    return {name,nets:positional.slice(0,3),model:positional[3]};
  }
  if(ch==='E'||ch==='G'||ch==='F'||ch==='H'){
    const n=ch==='E'||ch==='G'?4:2;
    return {name,nets:positional.slice(0,n),model:ch.toLowerCase()};
  }
  if(ch==='X'){
    if(positional.length<2)return null;
    return {name,nets:positional.slice(0,-1),model:positional.at(-1)};
  }
  return null;
}

function parseSpectreInstance(line){
  const clean=line.replace(/\/\/.*$/,'').trim();
  if(!clean||clean.startsWith('*'))return null;
  const first=clean.split(/\s+/)[0].toLowerCase();
  if(SPECTRE_SKIP_KW.has(first))return null;
  const m=clean.match(/^([A-Za-z0-9_.$\\<>-]+)\s*\(([^)]*)\)\s+([A-Za-z0-9_.$\\-]+)(?:\s|$)/);
  if(m){
    const nets=m[2].trim().split(/\s+/).filter(Boolean);
    return {name:m[1],nets,model:m[3]};
  }
  // Parenthesis-free Spectre instance: `R0 in out resistor r=1k`
  const tokens=clean.split(/\s+/);
  const positional=[];
  for(let i=1;i<tokens.length;i++){
    if(tokens[i].includes('='))break;
    positional.push(tokens[i]);
  }
  if(positional.length>=3){
    return {name:tokens[0],nets:positional.slice(0,-1),model:positional.at(-1)};
  }
  return null;
}

/**
 * Prepare a plain Spectre or SPICE netlist for RNL WASM solving:
 * - Preserves all electrical statements byte-for-byte;
 * - Removes any prior auto-generated solver blocks (idempotent);
 * - Injects per-scope `&net @ROUTE` directives so `rnl-solver` routes orthogonal wires
 *   with junctions instead of leaving disconnected pins;
 * - Injects clean NMOS4/PMOS4/passive symbols for unrecognized PDK primitive models.
 */
export function preparePlainNetlistForSolver(text,{
  fileName='',
  dialect=null,
  injectRoutes=true,
  injectPdkSymbols=true,
}={}){
  const effDialect=dialect||detectNetlistDialect(fileName,text);
  const commentPrefix=effDialect==='spice'?'* ':'// ';
  const stripped=stripGeneratedAutoLayoutBlocks(text);
  const rawLines=stripped.split(/\r?\n/);

  // Ensure line 1 is a safe comment so RNL never treats a live directive on line 1 as SPICE title card
  const firstNonEmpty=rawLines[0]??'';
  if(firstNonEmpty&&!/^\s*(?:\/\/|\*)/.test(firstNonEmpty)){
    rawLines.unshift(`${commentPrefix}ChipDock schematic (${fileName||'circuit'})`);
  }

  const logical=joinLogicalLines(rawLines,effDialect);
  const declaredSubckts=new Set();
  const declaredModels=new Set();
  const scopes=[];
  const topScope={
    name:'__top__',
    ports:[],
    instances:[],
    insertLine:rawLines.length-1,
    endLine:null,
  };
  let activeScope=topScope;
  let lastTopInstLine=-1;
  let spiceEndLine=null;

  for(const item of logical){
    if(item.isComment)continue;
    const trimmed=item.text.trim();
    const low=trimmed.toLowerCase();
    if(effDialect==='spectre'){
      const subM=trimmed.match(/^(?:inline\s+)?subckt\s+([A-Za-z0-9_.$\\-]+)(?:\s+(.*))?$/i);
      if(subM){
        const sname=subM[1];
        const ports=(subM[2]||'').replace(/[()]/g,' ').trim().split(/\s+/).filter(p=>p&&!p.includes('='));
        declaredSubckts.add(sname);
        declaredSubckts.add(sname.toLowerCase());
        activeScope={name:sname,ports,instances:[],insertLine:item.end,endLine:null};
        scopes.push(activeScope);
        continue;
      }
      if(/^ends\b/i.test(trimmed)&&activeScope!==topScope){
        activeScope.endLine=item.start;
        activeScope=topScope;
        continue;
      }
      const modM=trimmed.match(/^model\s+([A-Za-z0-9_.$\\-]+)/i);
      if(modM){declaredModels.add(modM[1].toLowerCase());continue;}
      const inst=parseSpectreInstance(trimmed);
      if(inst){
        activeScope.instances.push(inst);
        if(activeScope===topScope)lastTopInstLine=item.end;
        else activeScope.insertLine=item.end;
      }
    }else{
      const subM=trimmed.match(/^\.subckt\s+([A-Za-z0-9_.$\\-]+)(?:\s+(.*))?$/i);
      if(subM){
        const sname=subM[1];
        const ports=(subM[2]||'').trim().split(/\s+/).filter(p=>p&&!p.includes('='));
        declaredSubckts.add(sname);
        declaredSubckts.add(sname.toLowerCase());
        activeScope={name:sname,ports,instances:[],insertLine:item.end,endLine:null};
        scopes.push(activeScope);
        continue;
      }
      if(/^\.ends\b/i.test(trimmed)&&activeScope!==topScope){
        activeScope.endLine=item.start;
        activeScope=topScope;
        continue;
      }
      if(/^\.end(?:\s|$)/i.test(trimmed)){
        spiceEndLine=item.start;
        continue;
      }
      const modM=trimmed.match(/^\.model\s+([A-Za-z0-9_.$\\-]+)/i);
      if(modM){declaredModels.add(modM[1].toLowerCase());continue;}
      if(SPICE_SKIP_DOT.has(low.split(/\s+/)[0]))continue;
      const inst=parseSpiceInstance(trimmed);
      if(inst){
        activeScope.instances.push(inst);
        if(activeScope===topScope)lastTopInstLine=item.end;
        else activeScope.insertLine=item.end;
      }
    }
  }

  if(lastTopInstLine>=0){
    topScope.insertLine=lastTopInstLine;
  }else if(spiceEndLine!==null&&spiceEndLine>0){
    topScope.insertLine=spiceEndLine-1;
  }
  const allScopes=[...scopes,topScope];
  const insertions=new Map();

  for(const sc of allScopes){
    if(!sc.instances.length)continue;
    const stmts=[];
    const usedSymDefs=new Set();

    if(injectPdkSymbols){
      for(const inst of sc.instances){
        const devId=inferCustomDeviceSymbolId(inst.model,inst.nets.length,inst.name,declaredSubckts,declaredModels,effDialect);
        if(!devId)continue;
        const spec=BY_ID.get(devId);
        if(!spec?.symbolId||!spec?.symbolDef)continue;
        if(!usedSymDefs.has(spec.symbolId)){
          usedSymDefs.add(spec.symbolId);
          stmts.push({rawLines:stripInlineCommentPrefix(spec.symbolDef,commentPrefix)});
        }
        stmts.push({text:`${commentPrefix}  #${rnlQuote(inst.name)} @SET-SYMBOL ${spec.symbolId}`});
      }
    }

    if(injectRoutes){
      const netPins=new Map();
      for(const p of sc.ports)netPins.set(p,(netPins.get(p)||0)+1);
      for(const inst of sc.instances){
        for(const net of inst.nets){
          netPins.set(net,(netPins.get(net)||0)+1);
        }
      }
      const routed=[];
      for(const [net,count] of netPins.entries()){
        const lowNet=net.toLowerCase();
        if(sc===topScope&&GROUND_NETS.has(lowNet))continue;
        if(count>=2&&routed.length<96)routed.push(net);
      }
      for(const net of routed){
        stmts.push({text:`${commentPrefix}  &${rnlQuote(net)} @ROUTE-NET`});
      }
    }

    if(!stmts.length)continue;
    const block=[`${commentPrefix}@RNL(author="chipdock-autolayout") {`];
    stmts.forEach((st,idx)=>{
      const semi=idx<stmts.length-1?';':'';
      if(st.rawLines){
        const parts=st.rawLines.split('\n');
        parts[parts.length-1]=parts[parts.length-1]+semi;
        block.push(...parts);
      }else{
        block.push(st.text+semi);
      }
    });
    block.push(`${commentPrefix}}`);

    const lineIdx=sc!==topScope&&sc.endLine!==null
      ? Math.max(0,sc.endLine-1)
      : Math.max(0,sc.insertLine);
    if(!insertions.has(lineIdx))insertions.set(lineIdx,[]);
    insertions.get(lineIdx).push(block.join('\n'));
  }

  const out=[];
  for(let i=0;i<rawLines.length;i++){
    out.push(rawLines[i]);
    if(insertions.has(i)){
      for(const blk of insertions.get(i))out.push(blk);
    }
  }
  return {
    text:out.join('\n').replace(/\n*$/,'\n'),
    dialect:effDialect,
    scopeCount:allScopes.filter(s=>s.instances.length>0).length,
    instanceCount:allScopes.reduce((n,s)=>n+s.instances.length,0),
  };
}

/** Summarize solved Document metrics for UI banners and notifications. */
export function summarizeSolvedDocument(solvedDoc,report=null){
  const levels=Array.isArray(solvedDoc?.levels)?solvedDoc.levels:[];
  const objects=Array.isArray(solvedDoc?.objects)?solvedDoc.objects:[];
  const instances=objects.filter(o=>o&&o.kind==='instance').length;
  const unplacedInstances=levels.reduce((sum,lv)=>{
    const list=Array.isArray(lv?.unplaced)?lv.unplaced:[];
    return sum+list.reduce((n,u)=>{
      const ids=Array.isArray(u?.objects)?u.objects:[u?.object];
      return n+ids.filter(id=>objects[id]?.kind==='instance').length;
    },0);
  },0);
  // A manually authored drawing has no solver report. Check for multi-pin nets
  // without a visible wire as well. This cannot certify every branch of a net.
  let wireSegments=0;
  let unwiredNets=0;
  for(const level of levels){
    const pins=new Map(),wired=new Set();
    for(const hit of level.hits||[]){
      if(hit.kind==='wire')wireSegments++;
      for(const id of hit.objects||[]){
        if(objects[id]?.kind!=='net')continue;
        if(hit.kind==='pin')pins.set(id,(pins.get(id)||0)+1);
        if(hit.kind==='wire')wired.add(id);
      }
    }
    for(const [id,count] of pins)if(count>1&&!wired.has(id))unwiredNets++;
  }
  const emptyLevels=levels.filter(lv=>lv&&lv.empty).length;
  const unrouted=Array.isArray(report?.levels)
    ? report.levels.reduce((sum,l)=>sum+(Array.isArray(l?.unrouted)?l.unrouted.length:0),0)
    : 0;
  return {
    levels:levels.length,
    instances,
    placedInstances:Math.max(0,instances-unplacedInstances),
    unplacedInstances,
    emptyLevels,
    wireSegments,
    unrouted:Math.max(unrouted,unwiredNets),
  };
}

/** Build a structured prompt for requesting AI Agent schematic layout optimization. */
export function buildAgentLayoutPrompt({
  fileName='circuit.scs',
  text='',
  stats=null,
  error='',
  fromVirtuosoFallback=false,
}={}){
  const preview=String(text||'').slice(0,4500);
  const truncated=String(text||'').length>4500?'\n// ... (已截断，完整网表请用 chipdock_workbench 的 read_source 分页读取)':'';
  const statusLine=error
    ? `内置 RNL WASM 求解器未能完整完成布局：${error}`
    : stats
      ? `内置 RNL WASM 求解器已完成基础自动布局（${stats.levels} 个层级，已摆放 ${stats.placedInstances}/${stats.instances} 个器件${stats.unplacedInstances?`，仍有 ${stats.unplacedInstances} 个未摆放`:''}${stats.unrouted?`，${stats.unrouted} 条网络未完全走通`:''}）。`
      : '当前导入的网表尚无原理图坐标。';
  const virtNote=fromVirtuosoFallback
    ? '\n（说明：该网表从 Virtuoso 导出时未能提取到远端 OpenAccess 原图坐标，已退化为纯网表。）'
    : '';
  return [
    `请帮我为当前原理图「${fileName}」生成或优化整洁、易读的模拟电路 RNL 0.4 原理图布局与正交连线。`,
    statusLine+virtNote,
    '',
    '优化要求：',
    '1. 严格保持所有 Spectre/SPICE 电气器件、节点与参数完全不变（仅编辑本方言的 RNL 注释块）；',
    '2. 按模拟电路习惯排版：电源（VDD）在上、地（VSS/0）在下、信号流从左到右，差分对/电流镜左右对称并合理使用 `@ORIENT("MY")` 镜像；',
    '3. 受管库首次布局前用 find_symbol 和 inspect_symbol 核实 OA 身份和端序，缺少来源时用原生文件工具在目标库 library.json 的 model_bindings[模型名].symbol 中填写已核实的 OA library、cell、view，保留仿真字段。逐网表用 read_design 刷新版本，再执行 sync_pdk_symbols。遇到 blocked 时先报告原因，成功后回读源文件并按实际边框与端子坐标布局。核对四端 NMOS/PMOS 和无源器件的符号与端子。已布线时保留符号，确保正交无交叉（尽量少拐角）的 `@WIRE` 与 `$JUNCTION` 节点；',
    '4. 如缺语法上下文，按需读取一次 rnl-syntax。交付前逐层为每个声明的端口放置 `$IO_PORT` 并核对所接网络，将端口、器件布局和连线写回源文件，运行 check_delivery 并检查画布可读性。',
    '',
    '先核对 read_state。受管库查 workspace_info，保留每层直接 include，用 instance_path 和 read_source 定位共享定义并核对 design_sha256。优先用原生文件工具逐个编辑工作树文件，检查 check_library 和 impact。不要把子 Cell 展开写回父级。',
    '以下仅为当前文件预览，依赖与原文以工具回读为准。',
    '```spectre',
    preview+truncated,
    '```',
  ].join('\n');
}
