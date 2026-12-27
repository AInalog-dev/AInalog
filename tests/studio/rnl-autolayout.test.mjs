import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync,readdirSync,statSync} from 'node:fs';
import {join,relative,dirname,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {loadCore} from '../../apps/web/vendor/rnl-viewer/core/core.js';
import {loadSolver} from '../../apps/web/vendor/rnl-solver/solver.js';
import {
  buildAgentLayoutPrompt,
  detectNetlistDialect,
  hasAuthoredRnlGeometry,
  needsAutoLayout,
  preparePlainNetlistForSolver,
  stripGeneratedAutoLayoutBlocks,
} from '../../apps/web/studio/rnl-autolayout/prepare.js';
import {autoLayoutNetlist} from '../../apps/web/studio/rnl-autolayout/client.js';
import {
  hasPrivatePaths,
  saveImportedSnapshot,
  loadImportedSnapshot,
  resolveImportedSchematic,
  sanitizeCellId,
  sanitizeForPublicLibrary,
} from '../../apps/web/studio/import-actions.js';
import {buildImportedRnlSource} from '../../apps/web/studio/project-import.js';

const ROOT=resolve(dirname(fileURLToPath(import.meta.url)),'../..');
const SOLVER_DIR=join(ROOT,'apps/web/vendor/rnl-solver');
const WASM_CORE_BYTES=readFileSync(join(ROOT,'apps/web/vendor/rnl-viewer/core/rnl_runtime_wasm.wasm'));
const WASM_SOLVER_BYTES=readFileSync(join(SOLVER_DIR,'rnl_solver_wasm.wasm'));
const BUNDLED_PACKAGES=JSON.parse(readFileSync(join(ROOT,'apps/web/vendor/rnl-viewer/libraries/bundled.json'),'utf8'));

let cachedCore=null;
let cachedSolver=null;
async function getCore(){return cachedCore||(cachedCore=await loadCore(WASM_CORE_BYTES));}
async function getSolver(){return cachedSolver||(cachedSolver=await loadSolver(WASM_SOLVER_BYTES));}

test('vendored RNL 0.6.7 WASM solver matches provenance.json SHA-256 and file inventory',()=>{
  const manifest=JSON.parse(readFileSync(join(SOLVER_DIR,'provenance.json'),'utf8'));
  assert.equal(manifest.version,'0.6.7');
  assert.equal(manifest.rnl_spec_version,'0.4');
  const walk=dir=>readdirSync(dir).flatMap(name=>{
    const p=join(dir,name);
    return statSync(p).isDirectory()?walk(p):[relative(SOLVER_DIR,p).replaceAll('\\','/')];
  });
  assert.deepEqual(
    walk(SOLVER_DIR).filter(p=>p!=='provenance.json').sort(),
    manifest.files.map(f=>f.path).sort(),
  );
  for(const row of manifest.files){
    const raw=readFileSync(join(SOLVER_DIR,row.path));
    assert.equal(raw.length,row.bytes,row.path);
    assert.equal(createHash('sha256').update(raw).digest('hex'),row.sha256,row.path);
  }
});

test('plain Spectre RC, PDK hierarchical subckt, and SPICE diff pair auto-layout with 0 errors in viewer core',async()=>{
  const core=await getCore();
  const solver=await getSolver();

  const cases=[
    {
      fileName:'plain_rc.scs',
      expectedDialect:'spectre',
      expectedLevels:1,
      text:'simulator lang=spectre\nV1 (in 0) vsource dc=1.8\nR1 (in out) resistor r=1k\nC1 (out 0) capacitor c=1p\n',
    },
    {
      fileName:'pdk_inv.scs',
      expectedDialect:'spectre',
      expectedLevels:2,
      text:[
        'simulator lang=spectre',
        'subckt inv in out vdd vss',
        'MP0 (out in vdd vdd) pch_ulvt_mac w=2u l=30n',
        'MN0 (out in vss vss) nch_ulvt_mac w=1u l=30n',
        'ends inv',
        'Vdd (vdd 0) vsource dc=0.9',
        'Vin (in 0) vsource dc=0.45',
        'X1 (in out vdd 0) inv',
        'Cl (out 0) capacitor c=50f',
        '',
      ].join('\n'),
    },
    {
      fileName:'diff_amp.sp',
      expectedDialect:'spice',
      expectedLevels:1,
      text:[
        '* Plain SPICE Differential Pair without .model',
        'Vdd vdd 0 1.8',
        'Iss tail 0 100u',
        'M1 outn inp tail 0 nmos W=2u L=180n',
        'M2 outp inn tail 0 nmos W=2u L=180n',
        'R1 vdd outn 10k',
        'R2 vdd outp 10k',
        '.end',
        '',
      ].join('\n'),
    },
  ];

  for(const item of cases){
    assert.equal(detectNetlistDialect(item.fileName,item.text),item.expectedDialect);
    const preDoc=core.build({entry:'/'+item.fileName,files:{['/'+item.fileName]:item.text},dialect:item.expectedDialect});
    assert.equal(hasAuthoredRnlGeometry(item.text),false);
    assert.equal(needsAutoLayout(preDoc,item.text),true,`${item.fileName} should trigger auto-layout`);

    const solved=await autoLayoutNetlist({
      fileName:item.fileName,
      text:item.text,
      solverOverride:solver,
    });
    assert.equal(solved.ok,true,`${item.fileName} solve failed: ${solved.error}`);
    assert.equal(solved.stats.levels,item.expectedLevels);
    assert.equal(solved.stats.unplacedInstances,0,`${item.fileName} should place every instance`);
    assert.equal(solved.stats.emptyLevels,0,`${item.fileName} should have zero empty levels`);
    assert.match(solved.text,/@WIRE\(/,`${item.fileName} should generate routed wires`);
    assert.match(solved.text,/@VERSION\("0\.4"\)/,`${item.fileName} must emit RNL 0.4 for viewer compatibility`);

    // Must compile cleanly with zero errors in ChipDock's vendored RNL viewer core (0.6.7)
    const viewerDoc=core.build({entry:'/'+item.fileName,files:{['/'+item.fileName]:solved.text},dialect:solved.dialect});
    assert.equal(viewerDoc.failed,null);
    assert.deepEqual(viewerDoc.diagnostics.filter(d=>d.severity==='error'||d.severity==='fatal'),[]);
    assert.ok(viewerDoc.levels.every(lv=>!lv.empty&&lv.svg.length>500));

    // The workbench viewer builds with include_std (standard symbol package). Solved wires must stay
    // aligned with those symbol pins instead of turning into diagonal segments.
    const stdViewerDoc=core.build({
      entry:'/'+item.fileName,
      files:{...BUNDLED_PACKAGES,['/'+item.fileName]:solved.text},
      dialect:solved.dialect,
      include_std:true,
      auto_include:true,
      svg:true,
    });
    assert.equal(stdViewerDoc.failed,null);
    assert.deepEqual(stdViewerDoc.diagnostics.filter(d=>d.severity==='error'||d.severity==='fatal'),[]);
    const stdWires=stdViewerDoc.levels.flatMap(lv=>(lv.hits||[]).filter(hit=>hit.kind==='wire'));
    assert.ok(stdWires.length>0,`${item.fileName} should render wires with standard symbols`);
    for(const wire of stdWires){
      for(let i=1;i<wire.points.length;i++){
        const [x1,y1]=wire.points[i-1],[x2,y2]=wire.points[i];
        assert.ok(x1===x2||y1===y2,`${item.fileName} wire must be orthogonal: ${JSON.stringify(wire.points)}`);
      }
    }

    // PDK transistors inside subckt inv must render as real NMOS/PMOS symbols (not dashed fallback boxes)
    if(item.fileName==='pdk_inv.scs'){
      const invLv=viewerDoc.levels.find(l=>l.title==='inv');
      assert.ok(invLv);
      assert.equal(invLv.svg.includes('stroke-dasharray'),false,'PDK MOS must render with NMOS/PMOS symbols');
    }

    // Re-running auto-layout with a different strategy must be idempotent with zero duplicate blocks
    const reSolved=await autoLayoutNetlist({
      fileName:item.fileName,
      text:solved.text,
      layout:'rows',
      solverOverride:solver,
    });
    assert.equal(reSolved.ok,true);
    const reDoc=core.build({entry:'/'+item.fileName,files:{['/'+item.fileName]:reSolved.text},dialect:reSolved.dialect});
    assert.deepEqual(reDoc.diagnostics.filter(d=>d.severity==='error'||d.severity==='fatal'),[]);
    assert.equal(reSolved.stats.unplacedInstances,0);
  }
});

test('multi-file plain netlist auto-layouts both top-level and included subcircuit files',async()=>{
  const core=await getCore();
  const solver=await getSolver();
  const child='simulator lang=spectre\nsubckt buf in out vdd vss\nMP0 (out in vdd vdd) pch_svt w=2u l=60n\nMN0 (out in vss vss) nch_svt w=1u l=60n\nends buf\n';
  const top='simulator lang=spectre\ninclude "buf.scs"\nVdd (vdd 0) vsource dc=1.2\nVin (in 0) vsource dc=0.6\nX0 (in out vdd 0) buf\nC0 (out 0) capacitor c=20f\n';

  const solved=await autoLayoutNetlist({
    entryPath:'top.scs',
    fileName:'top.scs',
    text:top,
    supportFiles:{'buf.scs':child},
    solverOverride:solver,
  });
  assert.equal(solved.ok,true,solved.error);
  assert.equal(solved.stats.levels,2);
  assert.equal(solved.stats.unplacedInstances,0);
  assert.ok(solved.rnlSnapshot['/buf.scs'].includes('@PLACE('),'Included child file must receive coordinates too');
  const viewerDoc=core.build({entry:'/top.scs',files:solved.rnlSnapshot,dialect:'spectre'});
  assert.deepEqual(viewerDoc.diagnostics.filter(d=>d.severity==='error'||d.severity==='fatal'),[]);
  assert.ok(viewerDoc.levels.every(lv=>!lv.empty));
});

test('temporary OA snapshot retains model declarations alongside reachable child files',t=>{
  const storage=new Map();
  const previous=Object.getOwnPropertyDescriptor(globalThis,'localStorage');
  t.after(()=>{
    if(previous)Object.defineProperty(globalThis,'localStorage',previous);
    else delete globalThis.localStorage;
  });
  Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{
    setItem:(k,v)=>storage.set(k,v),getItem:k=>storage.get(k),
  }});
  const text='// SI\nsimulator lang=spectre\ninclude "cells/Stage.scs"\nX0 (a b) Stage\n';
  const supportFiles={'cells/Stage.scs':'subckt Stage a b\nI0 (a b) nfet_mac\nends Stage\n'};
  const modelBindings={nfet_mac:{kind:'pdk',port_count:2,symbol:{library:'OA',cell:'Fet',view:'symbol'}}};
  const source=buildImportedRnlSource({fileName:'tb.scs',text,supportFiles});
  assert.ok(saveImportedSnapshot({text,entryPath:source.path,rnlSnapshot:source.rawSnapshot,
    fileName:'tb.scs',fromSchematic:true,modelBindings}));
  const restored=loadImportedSnapshot();
  assert.deepEqual(restored.modelBindings,modelBindings);
  assert.deepEqual(restored.supportFiles,supportFiles);
  assert.equal(restored.text,text);
});

test('resolveImportedSchematic NEVER overwrites Virtuoso OA coordinates and preserves authored RNL verbatim',async()=>{
  const core=await getCore();
  const solver=await getSolver();

  // 1. Virtuoso OA export with rnlApplied=true must bypass solver completely (zero Agent, zero re-layout)
  const virtuosoText=[
    '// Exported from Virtuoso schematic mylib/inv_tb (schematic)',
    '// @RNL(type="header") { @VERSION("0.4"); @USE-PACKAGE(name="rnl-std-all", version="0.4") }',
    'simulator lang=spectre',
    'include "cells/Stage.scs"',
    'I0 (in out) Stage',
    '// @RNL(author="spiceowl-virtuoso") {',
    '//   #"I0" @PLACE(12, 8) => @ORIENT("R0")',
    '// }',
    '',
  ].join('\n');
  assert.equal(hasAuthoredRnlGeometry(virtuosoText),true);
  const stage=`// Stage
// @RNL(type="header") { @VERSION("0.4"); @USE-PACKAGE(name="rnl-std-all", version="0.4") }
simulator lang=spectre
subckt Stage IN OUT
R0 (IN OUT) resistor r=1k
// @RNL(author="spiceowl-virtuoso") {
//   %symbol_0 = @DEFINE-SYMBOL(box=[-8,-1,8,1]) {
//     @LINE {(-8,0) (8,0)};
//     %_pin_1 = (-8,0) @PIN(terminal=1, direction="left");
//     %_pin_2 = (8,0) @PIN(terminal=2, direction="right")
//   };
//   #"R0" @SET-SYMBOL %symbol_0;
//   #"R0" @PLACE(0,0) => @ORIENT("R0");
//   %port_0 = $IO_PORT @ATTACH &"IN" => @PLACE(-16,0);
//   %port_1 = $IO_PORT @ATTACH &"OUT" => @PLACE(16,0);
//   &"IN" @WIRE {%port_0::pin #"R0":1};
//   &"OUT" @WIRE {#"R0":2 %port_1::pin}
// }
ends Stage
`;
  const supportFiles={'cells/Stage.scs':stage};
  const source=buildImportedRnlSource({fileName:'inv_tb.scs',text:virtuosoText,supportFiles});
  assert.equal(source.snapshot['/inv_tb.scs'],virtuosoText);
  assert.equal(source.snapshot['/cells/Stage.scs'],stage);
  const vDoc=core.build({entry:source.path,files:source.snapshot,dialect:'spectre'});
  assert.ok(!vDoc.failed,vDoc.failed);
  assert.deepEqual(vDoc.diagnostics.filter(d=>d.severity==='error'),[]);
  const stageLevel=vDoc.levels.find(level=>level.title==='Stage');
  assert.deepEqual(stageLevel.usages.filter(u=>u.definition==='$IO_PORT'&&u.has_drawing).map(u=>u.id),
    ['%port_0','%port_1']);
  assert.equal(needsAutoLayout(vDoc,virtuosoText),false);

  let solverCalled=false;
  const vRes=await resolveImportedSchematic({
    payload:{
      fileName:'inv_tb.scs',
      text:virtuosoText,
      fromSchematic:true,
      rnlApplied:true,
      supportFiles,
      rnlStats:{applied:true,cells:2,placed:2,wires:2},
    },
    doc:vDoc,
    rnlSource:source,
    solverOverride:{solve(){solverCalled=true;throw Error('Solver must never run on Virtuoso OA coordinates');}},
  });
  assert.equal(solverCalled,false);
  assert.equal(vRes.mode,'virtuoso');
  assert.equal(vRes.text,virtuosoText);
  assert.equal(vRes.rnlSnapshot['/cells/Stage.scs'],stage);
  assert.equal(vRes.supportFiles['cells/Stage.scs'],stage);
  assert.equal(vRes.autoLayoutApplied,false);

  // 2. Virtuoso export when remote OA dump failed (rnlApplied=false) warns and falls back to RNL Solver
  const plainFallback='simulator lang=spectre\nV1 (in 0) vsource dc=1.8\nR1 (in out) resistor r=1k\nC1 (out 0) capacitor c=1p\n';
  const fDoc=core.build({entry:'/tb.scs',files:{'/tb.scs':plainFallback},dialect:'spectre'});
  const notices=[];
  let reopened=null;
  const fRes=await resolveImportedSchematic({
    payload:{
      fileName:'tb.scs',
      text:plainFallback,
      fromSchematic:true,
      rnlApplied:false,
      warnings:['OA SKILL geometry extraction unavailable'],
    },
    doc:fDoc,
    rnlSource:buildImportedRnlSource({fileName:'tb.scs',text:plainFallback}),
    openRnlSource:async src=>{reopened=src;},
    notify:(msg,opts)=>notices.push({msg,opts}),
    solverOverride:solver,
  });
  assert.equal(fRes.mode,'autolayout');
  assert.equal(fRes.fromVirtuosoFallback,true);
  assert.ok(reopened);
  assert.ok(notices.some(n=>n.opts?.kind==='warning'&&n.msg.includes('未能从远端 Virtuoso 提取原图坐标')));
  assert.match(fRes.text,/@PLACE\(/);

  // 3. Authored built-in RC schematic is also untouched
  const rcText=readFileSync(join(ROOT,'apps/web/demo/rc.scs'),'utf8');
  const rcDoc=core.build({entry:'/rc.scs',files:{'/rc.scs':rcText},dialect:'spectre'});
  assert.equal(hasAuthoredRnlGeometry(rcText),true);
  assert.equal(needsAutoLayout(rcDoc,rcText),false);
});

test('library sanitization, Agent layout prompt, and generated-block stripping behave cleanly',()=>{
  const withPrivate='// Exported from /home/alice/work/tb\ninclude "/home/alice/pdk/models.scs" section=tt\nR0 (a b) resistor r=1k\n';
  assert.equal(hasPrivatePaths(withPrivate),true);
  const sanitized=sanitizeForPublicLibrary(withPrivate);
  assert.equal(hasPrivatePaths(sanitized),false);
  assert.match(sanitized,/R0 \(a b\) resistor r=1k/);
  assert.equal(sanitizeCellId('My Top/Cell (v2).scs'),'My_Top_Cell_v2_');

  const prompt=buildAgentLayoutPrompt({
    fileName:'amp.scs',
    text:'simulator lang=spectre\nR0 (a b) resistor r=1k\n',
    stats:{levels:1,instances:1,placedInstances:1,unplacedInstances:0,unrouted:0},
  });
  assert.match(prompt,/RNL 0\.4/);
  assert.match(prompt, /find_symbol.*inspect_symbol.*library\.json.*model_bindings\[模型名\]\.symbol.*read_design.*sync_pdk_symbols/);
  assert.doesNotMatch(prompt, /register_model_symbols/);
  assert.match(prompt,/amp\.scs/);
  assert.match(prompt,/instance_path.*read_source.*design_sha256/);

  const prep=preparePlainNetlistForSolver('V1 (in 0) vsource dc=1\nR1 (in out) resistor r=1k\n',{fileName:'a.scs'});
  assert.match(prep.text.split('\n')[0],/^\/\//,'Line 1 must stay a comment for Spectre/RNL');
  assert.equal(stripGeneratedAutoLayoutBlocks(prep.text).includes('chipdock-autolayout'),false);
});
