// Split a multi-cell Spectre/SPICE netlist into one file per subcircuit.
//
// SpiceOwl's Virtuoso export emits a single flat file containing every
// subcircuit definition plus the top-level instances and their RNL geometry.
// Agent/library files may also contain one embedded subcircuit alongside a
// top-level testbench. The managed schematic source (reference-source.js)
// requires each file to declare at most one cell and no top-level body next
// to an embedded definition, so the importer rewrites either shape into:
//
//   entry.scs      header + top-level instances/RNL + include "child.scs"
//   child.scs      one `subckt <name> ... ends` block + its RNL records
//
// Each child keeps the RNL header (or gets a 0.3 header when the block owns
// RNL records) so the existing 0.3 -> 0.4 compatibility upgrade still runs.

const SUBCTK_START=/^\s*\.?subckt\s+([^\s(;]+)/i;
const SUBCTK_END=/^\s*\.?ends(?:\s|;|$)/i;
const SPICE_END=/^\s*\.end(?:\s|;|$)/i;
const RNL_HEADER=/@RNL\s*\(\s*type\s*=\s*["']header["']\s*\)/i;
const RNL_RECORD=/@RNL\b/i;
const IGNORABLE_TOP=/^(?:simulator\s+lang\s*=|(?:\.?include|\.?inc|ahdl_include|`include)\b|(?:\.?global|global|\.?param|\.?parameters|\.?option|\.?options|\.?temp|\.?lib|\.?endl|\.?end(?:\s|;|$)|\.?model\b|section|endsection|library)\b|\+)/i;

function detectSpiceDialect(entryName,source){
  if(/\.(?:sp|spi|spice|cir)$/i.test(String(entryName||'')))return true;
  if(/^\s*simulator\s+lang\s*=\s*spectre\b/im.test(source))return false;
  return /^\s*\.(?:subckt|ends|end|include|inc|lib|param|model)\b/im.test(source);
}

function escapeRegExp(value){
  return String(value).replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
}

function referencesName(text,name){
  if(!name)return false;
  return new RegExp('(^|[^A-Za-z0-9_$])'+escapeRegExp(name)+'($|[^A-Za-z0-9_$])','i').test(text);
}

function isComment(line){
  const trimmed=line.trim();
  return !trimmed||trimmed.startsWith('//')||trimmed.startsWith('*')||trimmed.startsWith(';');
}

function isTopGeometry(line){
  const trimmed=line.trim();
  return /^(?:\/\/|\*)\s*@RNL\b/.test(trimmed)&&!RNL_HEADER.test(trimmed);
}

function safeFileStem(name){
  let stem=String(name||'').trim()
    .replace(/[^A-Za-z0-9_.-]+/g,'_')
    .replace(/^\.+/,'')
    .replace(/\.+$/,'')
    .slice(0,96);
  if(!stem)stem='cell';
  if(/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(stem))stem='cell_'+stem;
  return stem;
}

/** Copy the entry's existing RNL header block (single- or multi-line). */
function extractRnlHeader(lines){
  for(let i=0;i<lines.length;i++){
    if(!RNL_HEADER.test(lines[i]))continue;
    const picked=[];
    let depth=0;
    let opened=false;
    for(let j=i;j<lines.length;j++){
      picked.push(lines[j]);
      for(const char of lines[j]){
        if(char==='{'){depth++;opened=true;}
        else if(char==='}')depth--;
      }
      if(opened&&depth<=0)break;
      if(!opened&&j>i)break;
      if(picked.length>=48)break;
    }
    return picked.length?picked:null;
  }
  return null;
}

/**
 * Split a netlist text with two or more `subckt` declarations, or a single
 * embedded subcircuit plus a top-level body (such as a testbench).
 * Returns the unchanged text when no split is needed or when a subcircuit is unclosed.
 *
 * @param {object} input
 * @param {string} input.text           raw entry netlist text
 * @param {string} [input.fileName]     entry file basename
 * @param {string} [input.cellName]     top cell name (from the remote export)
 * @param {string} [input.entryPath]    entry path relative to the project root
 * @param {Iterable<string>} [input.reservedPaths] project/snapshot paths already in use
 */
export function splitMultiCellNetlist({
  text='',
  fileName='imported.scs',
  cellName='',
  entryPath='',
  reservedPaths=[],
}={}){
  const source=String(text??'');
  const cleanEntry=String(entryPath||fileName||'imported.scs').replace(/\\/g,'/').replace(/^\/+/,'');
  const baseDir=cleanEntry.includes('/')?cleanEntry.slice(0,cleanEntry.lastIndexOf('/')+1):'';
  const unchanged={split:false,text:source,entryText:source,files:[],moved:[],kept:null};
  if(!source.trim())return unchanged;

  const eol=source.includes('\r\n')?'\r\n':'\n';
  const lines=source.split(/\r?\n/);
  const blocks=[];
  for(let i=0;i<lines.length;i++){
    const start=SUBCTK_START.exec(lines[i]);
    if(!start)continue;
    let end=-1;
    for(let j=i+1;j<lines.length;j++){
      if(SUBCTK_START.test(lines[j]))break;
      if(SUBCTK_END.test(lines[j])){end=j;break;}
    }
    if(end<0)return unchanged;
    blocks.push({
      name:start[1],
      start:i,
      end,
      text:lines.slice(i,end+1).join(eol),
    });
    i=end;
  }
  if(!blocks.length)return unchanged;

  const inBlock=index=>blocks.find(block=>index>=block.start&&index<=block.end)||null;
  const topLines=lines.filter((_,index)=>!inBlock(index));
  const hasTopBody=topLines.some(line=>!isComment(line)&&!IGNORABLE_TOP.test(line.trim()))||topLines.some(isTopGeometry);
  // A single subckt alone is a valid cell file. Only split when that subckt
  // is mixed with a top-level body, which would otherwise make the entry
  // both an embedded cell and a top-level circuit.
  if(blocks.length<2&&!hasTopBody)return unchanged;

  // A container/wrapper entry may itself hold the root subcircuit while only
  // including its children. Keep that root (cell name first, then the unique
  // unreferenced cell); otherwise this is a flat export whose top-level body
  // stays in the entry and every subcircuit block moves out.
  let keepIndex=-1;
  if(!hasTopBody){
    const targets=new Set([
      cellName,
      String(fileName||'').replace(/\.[^.]+$/,''),
    ].map(value=>String(value||'').trim().toLowerCase()).filter(Boolean));
    keepIndex=blocks.findIndex(block=>targets.has(block.name.toLowerCase()));
    if(keepIndex<0){
      const referenced=new Set();
      for(let i=0;i<blocks.length;i++){
        for(let j=0;j<blocks.length;j++){
          if(i===j)continue;
          if(referencesName(blocks[i].text,blocks[j].name))referenced.add(blocks[j].name.toLowerCase());
        }
      }
      const roots=blocks
        .map((block,index)=>({block,index}))
        .filter(({block})=>!referenced.has(block.name.toLowerCase()));
      if(roots.length===1)keepIndex=roots[0].index;
    }
  }

  const kept=keepIndex>=0?blocks[keepIndex].name:null;
  const movedBlocks=blocks.filter((_,index)=>index!==keepIndex);
  const spiceDialect=detectSpiceDialect(cleanEntry,source);
  const childExt=spiceDialect?'.sp':'.scs';
  const commentPrefix=spiceDialect?'* ':'// ';
  const includePrefix=spiceDialect?'.include ':'include ';
  const header=extractRnlHeader(lines);
  const reserved=new Set();
  for(const raw of reservedPaths||[]){
    const value=String(raw||'').replace(/\\/g,'/').toLowerCase();
    if(value)reserved.add(value.startsWith('/')?value:'/'+value);
  }
  reserved.add(('/'+cleanEntry).toLowerCase());

  function uniqueFileName(cellNameValue){
    const stem=safeFileStem(cellNameValue);
    let candidate=stem+childExt;
    let suffix=1;
    const taken=value=>reserved.has(('/'+baseDir+value).toLowerCase())||reserved.has(('/'+value).toLowerCase());
    while(taken(candidate))candidate=stem+'_'+(suffix++)+childExt;
    reserved.add(('/'+baseDir+candidate).toLowerCase());
    reserved.add(('/'+candidate).toLowerCase());
    return candidate;
  }

  const files=[];
  for(const block of movedBlocks){
    const childFileName=uniqueFileName(block.name);
    const title=commentPrefix+'Cell '+block.name+' (split from '+cleanEntry+')';
    const head=[title];
    if(header)head.push(...header);
    else if(RNL_RECORD.test(block.text))head.push(commentPrefix+'@RNL(type="header") { @VERSION("0.3") }');
    head.push('');
    files.push({
      cell:block.name,
      fileName:childFileName,
      relativePath:baseDir+childFileName,
      text:[...head,block.text,''].join(eol),
    });
  }

  const movedSet=new Set(movedBlocks);
  const retained=[];
  for(let i=0;i<lines.length;i++){
    const block=inBlock(i);
    if(block&&movedSet.has(block))continue;
    retained.push(lines[i]);
  }
  while(retained.length&&!retained[retained.length-1].trim())retained.pop();
  if(files.length){
    const includeLines=['',commentPrefix+'Subcircuit cells split into separate files',...files.map(file=>includePrefix+'"'+file.fileName+'"')];
    const endIdx=spiceDialect?retained.findIndex(line=>SPICE_END.test(line)):-1;
    if(endIdx>=0){
      retained.splice(endIdx,0,...includeLines,'');
    }else{
      retained.push(...includeLines,'');
    }
  }
  const entryText=retained.join(eol)+eol;
  return {
    split:true,
    text:entryText,
    entryText,
    files,
    moved:files.map(file=>file.cell),
    kept,
  };
}

/** Subcircuit names declared in `text`, in first-appearance order, case-insensitively unique. */
export function subcircuitNames(text=''){
  const names=[];
  const seen=new Set();
  for(const line of String(text??'').split(/\r?\n/)){
    const match=SUBCTK_START.exec(line);
    if(!match)continue;
    const key=match[1].toLowerCase();
    if(seen.has(key))continue;
    seen.add(key);
    names.push(match[1]);
  }
  return names;
}

/**
 * Keep a save-to-library cell id from colliding with a shared subcircuit in
 * `supportFiles`. After splitting a cell+testbench file the top-level entry
 * is the testbench, while a support file still defines the original cell.
 */
export function avoidSharedSubcircuitCellId(cellId='',supportFiles={}){
  const id=String(cellId??'').trim();
  if(!id)return id;
  const shared=new Set();
  for(const body of Object.values(supportFiles||{})){
    for(const name of subcircuitNames(body))shared.add(name.toLowerCase());
  }
  if(!shared.has(id.toLowerCase()))return id;
  let candidate=id+'_tb';
  let suffix=2;
  while(shared.has(candidate.toLowerCase()))candidate=id+'_tb_'+(suffix++);
  return candidate;
}
