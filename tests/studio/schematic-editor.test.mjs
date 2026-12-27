import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {loadCore} from '../../apps/web/vendor/rnl-viewer/core/core.js';
import {upgradeRnlFiles03To04} from '../../modules/schematic/rnl-compat-upgrade.js';
import {boxAt,hitsAt} from '../../apps/web/vendor/rnl-viewer/hits.js';
import {
  addInstance,
  computeWorldPins,
  connectWire,
  deleteInstance,
  labelNet,
  moveInstance,
  nextOrientation,
  parseEditableScope,
  rotateInstance,
  transformPoint,
  updateInstanceProperties,
} from '../../apps/web/studio/schematic-editor/rnl-codec.js';
import {
  BUILTIN_DEVICES,
  buildCustomDeviceSpec,
  buildInstanceCatalog,
  extractModelsFromDocument,
  extractPdkModelsFromSession,
} from '../../apps/web/studio/schematic-editor/catalog.js';
import {
  buildFocusedSource,
  patchSourceSnapshot,
  resolveCanonicalFilePath,
  resolveDocFilePath,
  spliceLocalLevel,
  stubNetlistForFastBuild,
} from '../../apps/web/studio/schematic-editor/source-patch.js';
import {
  classifyCanvasDoubleClick,
  computeSourceSelection,
  computeTextareaScrollTop,
  formatSourceLocationBadge,
  resolveInstanceSourceLocation,
} from '../../apps/web/studio/schematic-editor/source-jump.js';

const RC_TEXT=readFileSync(new URL('../../apps/web/demo/rc.scs',import.meta.url),'utf8');
const BOOTSTRAP_TEXT=readFileSync(new URL('../../lib/pipetisar-real/RS9_L5_9bit_Bootstrap/schematic/RS9_L5_9bit_Bootstrap.scs',import.meta.url),'utf8');

test('parseEditableScope and computeWorldPins resolve placed RC and Virtuoso subckt pins accurately',()=>{
  const rcPins=computeWorldPins(RC_TEXT,'(top)');
  const r0Pin1=rcPins.find(p=>p.instance==='R0'&&p.terminal===1);
  const r0Pin2=rcPins.find(p=>p.instance==='R0'&&p.terminal===2);
  assert.ok(r0Pin1&&r0Pin2);
  assert.equal(r0Pin1.x,-5);assert.equal(r0Pin1.y,4);assert.equal(r0Pin1.net,'in');
  assert.equal(r0Pin2.x,5);assert.equal(r0Pin2.y,4);assert.equal(r0Pin2.net,'out');

  const bsPins=computeWorldPins(BOOTSTRAP_TEXT,'RS9_L5_9bit_Bootstrap');
  // M1 is at (-24, -6) R0 with %symbol_0 where pin 2 (gate) is at (0,0) and pin 1 (drain) is at (4,3)
  const m1Gate=bsPins.find(p=>p.instance==='M1'&&p.terminal===2);
  const m1Drain=bsPins.find(p=>p.instance==='M1'&&p.terminal===1);
  assert.ok(m1Gate&&m1Drain);
  assert.equal(m1Gate.x,-24);assert.equal(m1Gate.y,-6);assert.equal(m1Gate.net,'CLK');
  assert.equal(m1Drain.x,-20);assert.equal(m1Drain.y,-3);assert.equal(m1Drain.net,'net3');

  // Verify orientation transforms
  assert.deepEqual(transformPoint(4,3,'R90'),[-3,4]);
  assert.deepEqual(transformPoint(4,3,'R180'),[-4,-3]);
  assert.deepEqual(transformPoint(4,3,'R270'),[3,-4]);
  assert.deepEqual(transformPoint(4,3,'MX'),[4,-3]);
  assert.deepEqual(transformPoint(4,3,'MY'),[-4,3]);
  assert.equal(nextOrientation('R0','rotate'),'R90');
  assert.equal(nextOrientation('R270','rotate'),'R0');
  assert.equal(nextOrientation('R0','mirror-x'),'MX');
});

test('Q key updateInstanceProperties edits Spectre parameters and renames RNL references',()=>{
  const res=updateInstanceProperties(RC_TEXT,{
    scopeName:'(top)',
    instanceName:'R0',
    newName:'R_LOAD',
    model:'resistor',
    nodes:['in','out'],
    params:[{name:'r',value:'4.7k'}],
  });
  assert.match(res.text,/R_LOAD \(in out\) resistor r=4\.7k/);
  assert.match(res.text,/#"R_LOAD" @PLACE\(0,4\)/);
  assert.doesNotMatch(res.text,/\bR0 \(in out\)/);

  // Works on multi-line PDK MOS inside subckt
  const mosRes=updateInstanceProperties(BOOTSTRAP_TEXT,{
    scopeName:'RS9_L5_9bit_Bootstrap',
    instanceName:'M9',
    params:[{name:'l',value:'30n'},{name:'w',value:'500n'},{name:'nf',value:'2'},{name:'multi',value:'1'}],
  });
  assert.match(mosRes.text,/M9 \(CLKN CLK VSS VSS\) nch_ulvt_mac l=30n w=500n nf=2 multi=1/);
  assert.match(mosRes.text,/ends RS9_L5_9bit_Bootstrap/);
});

test('I key addInstance inserts Spectre statement, symbol definition, and semicolon-safe RNL placement',()=>{
  const resSpec=BUILTIN_DEVICES.find(d=>d.id==='resistor');
  const added=addInstance(RC_TEXT,{
    scopeName:'(top)',
    prefix:resSpec.prefix,
    model:resSpec.model,
    ports:resSpec.ports,
    params:resSpec.params,
    x:20,
    y:4,
    orient:'R0',
    symbolId:resSpec.symbolId,
    symbolDef:resSpec.symbolDef,
  });
  assert.equal(added.instanceName,'R1');
  assert.match(added.text,/R1 \(net1 net2\) resistor r=1k/);
  assert.match(added.text,/%cg_sym_resistor = @DEFINE-SYMBOL/);
  assert.match(added.text,/#"R1" @SET-SYMBOL %cg_sym_resistor;/);
  assert.match(added.text,/#"R1" @PLACE\(20, 4\) => @ORIENT\("R0"\)/);
  // Previous last RNL line in rc.scs lacked a trailing semicolon; codec must have added one!
  assert.match(added.text,/@PLACE\(8\.5,5\.2\);/);

  // Adding a second resistor reuses existing %cg_sym_resistor without duplicating it
  const added2=addInstance(added.text,{
    scopeName:'(top)',
    prefix:'R',
    model:'resistor',
    ports:['1','2'],
    params:[{name:'r',value:'2k'}],
    x:32,
    y:4,
    symbolId:resSpec.symbolId,
    symbolDef:resSpec.symbolDef,
  });
  assert.equal(added2.instanceName,'R2');
  assert.equal((added2.text.match(/%cg_sym_resistor\s*=\s*@DEFINE-SYMBOL/g)||[]).length,1);

  // Adding a custom subcircuit onto a bare Spectre file creates header + RNL block + block symbol
  const bare='simulator lang=spectre\nR0 (a b) resistor r=1k\n';
  const bareAdded=addInstance(bare,{scopeName:'(top)',prefix:'X',model:'MyAmp',ports:['vinp','vinn','vout','vdd'],x:10,y:0});
  assert.match(bareAdded.text,/@RNL\(type="header"\)\s*\{\s*@VERSION\("0\.4"\);\s*@USE-PACKAGE\(name="rnl-std-all", version="0\.4"\)\s*\}/);
  assert.match(bareAdded.text,/X1 \(net1 net2 net3 net4\) MyAmp/);
  assert.match(bareAdded.text,/%cg_sym_MyAmp = @DEFINE-SYMBOL/);
  assert.match(bareAdded.text,/#"X1" @PLACE\(10, 0\) => @ORIENT\("R0"\)/);
});

test('M/R/Del moveInstance, rotateInstance, and deleteInstance update RNL and Spectre cleanly',()=>{
  const moved=moveInstance(RC_TEXT,{scopeName:'(top)',instanceName:'R0',x:4,y:8});
  assert.match(moved.text,/#"R0" @PLACE\(4, 8\) => @ORIENT\("R0"\)/);

  const rotated=rotateInstance(moved.text,{scopeName:'(top)',instanceName:'R0',mode:'rotate'});
  assert.equal(rotated.orient,'R90');
  assert.match(rotated.text,/#"R0" @PLACE\(4, 8\) => @ORIENT\("R90"\)/);

  const deleted=deleteInstance(rotated.text,{scopeName:'(top)',instanceName:'R0'});
  const parsed=parseEditableScope(deleted.text,'(top)');
  assert.equal(parsed.instances.some(i=>i.name==='R0'),false);
  assert.doesNotMatch(deleted.text,/#"R0"/);
});

test('W key connectWire merges Spectre nets and appends orthogonal @WIRE, and L key renames nets',()=>{
  const resSpec=BUILTIN_DEVICES.find(d=>d.id==='resistor');
  const withR1=addInstance(RC_TEXT,{
    scopeName:'(top)',
    prefix:'R',
    model:'resistor',
    ports:['1','2'],
    params:[{name:'r',value:'2k'}],
    x:24,
    y:4,
    symbolId:resSpec.symbolId,
    symbolDef:resSpec.symbolDef,
  }).text;

  const pins=computeWorldPins(withR1,'(top)');
  const r0Right=pins.find(p=>p.instance==='R0'&&p.terminal===2); // net 'out'
  const r1Left=pins.find(p=>p.instance==='R1'&&p.terminal===1);  // net 'net1'
  assert.equal(r0Right.net,'out');
  assert.equal(r1Left.net,'net1');

  const wired=connectWire(withR1,{
    scopeName:'(top)',
    start:{kind:'pin',...r0Right},
    end:{kind:'pin',...r1Left},
    waypoints:[{x:12,y:4}],
  });
  // Named net 'out' takes priority over auto-generated 'net1'!
  assert.equal(wired.net,'out');
  assert.match(wired.text,/R1 \(out net2\) resistor r=2k/);
  assert.match(wired.text,/%cg_w1 = &"out" @WIRE\(mode="straight"\) \{#"R0":2 \(12, 4\) #"R1":1\}/);

  // L key renames 'out' -> 'vout_filt' across Spectre instances and RNL wires
  const labeled=labelNet(wired.text,{scopeName:'(top)',oldNet:'out',newNet:'vout_filt',x:12,y:5});
  assert.match(labeled.text,/R0 \(in vout_filt\) resistor r=1k/);
  assert.match(labeled.text,/R1 \(vout_filt net2\) resistor r=2k/);
  assert.match(labeled.text,/&"vout_filt" @WIRE/);
  assert.match(labeled.text,/\(12, 5\) @TEXT\("vout_filt"/);
});

test('buildInstanceCatalog dynamically discovers probed PDK models, active netlist models, subcircuits, and Verilog-A',()=>{
  const mockPdkSession={
    selected_candidate_id:'pdk-n6',
    discovery:{
      candidates:[
        {
          candidate_id:'pdk-n6',
          label:'TSMC N6 (remote)',
          model_contracts:[
            {name:'nch_svt_mac',polarity:'n',ordered_terminal_roles:['d','g','s','b']},
            {name:'pch_hvt_mac',polarity:'p',ordered_terminal_roles:['d','g','s','b']},
          ],
        },
      ],
    },
  };
  const extractedPdk=extractPdkModelsFromSession(mockPdkSession);
  assert.equal(extractedPdk.detected,true);
  assert.equal(extractedPdk.label,'TSMC N6 (remote)');
  assert.deepEqual(extractedPdk.models.map(m=>m.model),['nch_svt_mac','pch_hvt_mac']);

  const docModels=extractModelsFromDocument({
    levels:[{title:'(top)'},{title:'RS9_L5_9bit_Bootstrap'}],
    files:[{path:'/RS9_L5_9bit_Bootstrap.scs',text:BOOTSTRAP_TEXT}],
  });
  const docModelNames=docModels.map(m=>m.model);
  assert.ok(docModelNames.includes('nch_ulvt_mac'));
  assert.ok(docModelNames.includes('pch_ulvt_mac'));
  assert.ok(docModelNames.includes('nch_lvt_mac'));
  assert.ok(docModelNames.includes('cfmom_2t'));
  assert.equal(docModels.find(m=>m.model==='nch_ulvt_mac').symbolId,'%cg_sym_nmos4');
  assert.equal(docModels.find(m=>m.model==='pch_ulvt_mac').symbolId,'%cg_sym_pmos4');
  assert.equal(docModels.find(m=>m.model==='cfmom_2t').symbolId,'%cg_sym_capacitor');

  const catalog=buildInstanceCatalog({
    doc:{
      levels:[{title:'TOP'},{title:'PIPE_MDAC4_G8_SC',lines:[1,1,2]}],
      files:[{path:'/RS9_L5_9bit_Bootstrap.scs',text:BOOTSTRAP_TEXT},
        {path:'/amp.scs',text:'subckt PIPE_MDAC4_G8_SC VINP VINN VOUTP VOUTN\nends PIPE_MDAC4_G8_SC\n'}],
    },
    activeLibrary:{library:{cells:[{id:'Switch',name:'Switch',kind:'circuit'},{id:'TB_TOP',name:'TB_TOP',kind:'testbench'}]}},
    verilogaModels:[{moduleName:'PIPE_RailClamp',path:'lib/a/PIPE_RailClamp.va',text:'module PIPE_RailClamp(in, out, vdd, vss);\nendmodule'}],
    pdkSession:mockPdkSession,
  });
  assert.equal(catalog.pdkStatus.detected,true);
  assert.equal(catalog.pdkStatus.pdkModelCount,2);
  assert.ok(catalog.pdkStatus.docModelCount>=4);
  assert.ok(catalog.some(i=>i.model==='nch_svt_mac'&&i.category==='已探测 PDK 器件'));
  assert.ok(catalog.some(i=>i.model==='nch_ulvt_mac'&&i.category==='当前工程 PDK 器件'));
  assert.ok(catalog.some(i=>i.id==='resistor'));
  assert.ok(catalog.some(i=>i.id==='gnd'));
  const sub=catalog.find(i=>i.model==='PIPE_MDAC4_G8_SC');
  assert.deepEqual(sub.ports,['VINP','VINN','VOUTP','VOUTN']);
  const va=catalog.find(i=>i.model==='PIPE_RailClamp');
  assert.deepEqual(va.ports,['in','out','vdd','vss']);
  // Testbenches excluded from instantiable cells
  assert.equal(catalog.some(i=>i.model==='TB_TOP'),false);

  // Without remote PDK session and on RC-only file, report PDK as not detected honestly
  const rcCatalog=buildInstanceCatalog({doc:{levels:[{title:'(top)'}],files:[{path:'/rc.scs',text:RC_TEXT}]}});
  assert.equal(rcCatalog.pdkStatus.detected,false);
  assert.equal(rcCatalog.pdkStatus.pdkModelCount,0);
  assert.equal(rcCatalog.pdkStatus.docModelCount,0);
  assert.ok(rcCatalog.some(i=>i.id==='nmos'));

  // Custom PDK device builder
  const custom=buildCustomDeviceSpec('nfet_01v8',{kind:'nmos',paramsText:'w=1u l=150n nf=2'});
  assert.equal(custom.model,'nfet_01v8');
  assert.equal(custom.symbolId,'%cg_sym_nmos4');
  assert.deepEqual(custom.params,[{name:'w',value:'1u'},{name:'l',value:'150n'},{name:'nf',value:'2'}]);
});

test('all generated RNL mutations compile cleanly with zero errors in real RNL WASM core',async()=>{
  const wasm=readFileSync(new URL('../../apps/web/vendor/rnl-viewer/core/rnl_runtime_wasm.wasm',import.meta.url));
  const core=await loadCore(wasm);
  const compile=(label,sourceText)=>{
    const doc=core.build({entry:'/test.scs',files:{'/test.scs':sourceText},dialect:'spectre'});
    const errors=(doc.diagnostics||[]).filter(d=>d.severity==='error'||d.severity==='fatal');
    assert.equal(doc.failed,null,`${label} should not fail build`);
    assert.deepEqual(errors,[],`${label} should have zero RNL diagnostics`);
    return doc;
  };
  let text=RC_TEXT;
  let x=20;
  for(const dev of BUILTIN_DEVICES){
    text=addInstance(text,{
      scopeName:'(top)',
      prefix:dev.prefix,
      model:dev.model,
      ports:dev.ports,
      params:dev.params,
      x,
      y:0,
      symbolId:dev.symbolId||'',
      symbolDef:dev.symbolDef||'',
      virtualKind:dev.virtualKind||null,
    }).text;
    compile('add '+dev.id,text);
    x+=12;
  }
  const customPdk=buildCustomDeviceSpec('nch_hvt_mac',{kind:'nmos',paramsText:'l=30n w=500n nf=2'});
  const customText=addInstance(text,{
    scopeName:'(top)',
    prefix:customPdk.prefix,
    model:customPdk.model,
    ports:customPdk.ports,
    params:customPdk.params,
    x:20,
    y:10,
    symbolId:customPdk.symbolId,
    symbolDef:customPdk.symbolDef,
  }).text;
  compile('add custom PDK MOS',customText);

  const blockText=addInstance(text,{scopeName:'(top)',prefix:'X',model:'MyBlock',ports:['vinp','vinn','vout','vdd'],x:20,y:16}).text;
  compile('add custom block',blockText);

  text=moveInstance(text,{scopeName:'(top)',instanceName:'R1',x:24,y:6}).text;
  compile('move R1',text);
  text=rotateInstance(text,{scopeName:'(top)',instanceName:'R1',mode:'rotate'}).text;
  compile('rotate R1',text);

  const pins=computeWorldPins(text,'(top)');
  const pA=pins.find(p=>p.instance==='R0'&&p.terminal===2);
  const pB=pins.find(p=>p.instance==='R1'&&p.terminal===1);
  text=connectWire(text,{scopeName:'(top)',start:{kind:'pin',...pA},end:{kind:'pin',...pB},waypoints:[{x:14,y:4}]}).text;
  compile('wire R0:2 -> R1:1',text);

  text=labelNet(text,{scopeName:'(top)',oldNet:'out',newNet:'vout_stage1',x:14,y:6}).text;
  compile('label net',text);
  text=updateInstanceProperties(text,{scopeName:'(top)',instanceName:'R1',params:[{name:'r',value:'4.7k'}]}).text;
  compile('update props',text);
  text=deleteInstance(text,{scopeName:'(top)',instanceName:'R1'}).text;
  compile('delete R1',text);
});

test('multi-file library projects resolve relative doc paths and aliases so edits place on canvas and target canonical files',async()=>{
  const catalog=JSON.parse(readFileSync(new URL('../../lib/catalog.json',import.meta.url),'utf8'));
  const libEntry=catalog.libraries.find(l=>l.id==='pipetisar-real');
  const lib=JSON.parse(readFileSync(new URL('../../'+libEntry.manifest,import.meta.url),'utf8'));
  const cell=lib.cells.find(c=>c.id==='TB_PIPE_RS9_N06');
  const view=cell.views.find(v=>v.id==='schematic');

  const snapshot=Object.create(null);
  for(const f of view.files)snapshot['/'+f]=readFileSync(new URL('../../'+f,import.meta.url),'utf8');
  for(const [logical,canonical] of Object.entries(view.aliases||{}))snapshot['/'+logical]=snapshot['/'+canonical];

  const entryPath='/'+view.entry;
  const baseSource={
    name:view.entry,
    path:entryPath,
    readonly:true,
    aliases:view.aliases,
    snapshot,
    open:async()=>({path:entryPath,text:snapshot[entryPath]}),
    read:async requested=>snapshot[requested]??null,
  };

  const wasm=readFileSync(new URL('../../apps/web/vendor/rnl-viewer/core/rnl_runtime_wasm.wasm',import.meta.url));
  const core=await loadCore(wasm);
  const doc1=core.build({entry:entryPath,files:upgradeRnlFiles03To04(snapshot),dialect:'spectre'});
  assert.equal(doc1.files[0].path,'TB_PIPE_RS9_N06.scs');
  assert.equal(resolveDocFilePath(doc1,doc1.files[0]),entryPath);

  // 1. Place capacitor C1 onto top-level TB_PIPE_RS9_N06
  const cap=BUILTIN_DEVICES.find(d=>d.id==='capacitor');
  const addedTop=addInstance(doc1.files[0].text,{
    scopeName:'(top)',
    prefix:cap.prefix,
    model:cap.model,
    ports:cap.ports,
    params:cap.params,
    x:104,
    y:-24,
    orient:'R0',
    symbolId:cap.symbolId,
    symbolDef:cap.symbolDef,
  });
  const patchedTop=patchSourceSnapshot(baseSource,{
    doc:doc1,
    fileIndex:0,
    targetPath:resolveDocFilePath(doc1,doc1.files[0]),
    rawPath:doc1.files[0].path,
    nextText:addedTop.text,
  });
  assert.equal(patchedTop.nextSource.text,undefined);
  assert.equal(patchedTop.nextSource.rawSnapshot[entryPath],addedTop.text);
  assert.equal((await patchedTop.nextSource.open()).text,patchedTop.nextSource.coreSnapshot[entryPath]);
  assert.equal(patchedTop.canonicalPath,entryPath);

  const doc2=core.build({entry:entryPath,files:patchedTop.nextSource.coreSnapshot,dialect:'spectre'});
  assert.equal(doc2.failed,null);
  assert.equal(doc2.files[0].text,patchedTop.nextSource.coreSnapshot[entryPath]);
  assert.ok(doc2.objects.some(o=>o.name==='C1'));
  assert.ok(doc2.levels[0].svg.includes('C1'));

  // 2. Edit an aliased descended subcircuit (RS9_L5_9bit_Bootstrap) inside TB_PIPE_RS9_N06
  const bsLevelIdx=doc2.levels.findIndex(l=>l.title==='RS9_L5_9bit_Bootstrap');
  assert.ok(bsLevelIdx>0);
  const bsFileIdx=doc2.levels[bsLevelIdx].lines[0];
  const bsFile=doc2.files[bsFileIdx];
  const bsResolved=resolveDocFilePath(doc2,bsFile);
  const bsCanonical=resolveCanonicalFilePath(bsResolved,view.aliases);
  assert.equal(bsCanonical,'/lib/pipetisar-real/RS9_L5_9bit_Bootstrap/schematic/RS9_L5_9bit_Bootstrap.scs');

  const res=BUILTIN_DEVICES.find(d=>d.id==='resistor');
  const addedSub=addInstance(patchedTop.nextSource.rawSnapshot[bsCanonical],{
    scopeName:'RS9_L5_9bit_Bootstrap',
    prefix:res.prefix,
    model:res.model,
    ports:res.ports,
    params:res.params,
    x:10,
    y:10,
    orient:'R0',
    symbolId:res.symbolId,
    symbolDef:res.symbolDef,
  });
  const patchedSub=patchSourceSnapshot(patchedTop.nextSource,{
    doc:doc2,
    fileIndex:bsFileIdx,
    targetPath:bsResolved,
    rawPath:bsFile.path,
    nextText:addedSub.text,
  });
  assert.equal(patchedSub.canonicalPath,bsCanonical);
  const subSource=patchedSub.nextSource;
  const projected=upgradeRnlFiles03To04({[bsCanonical]:addedSub.text})[bsCanonical];
  assert.notEqual(projected,addedSub.text);
  for(const path of [bsResolved,bsCanonical]){
    assert.equal(subSource.rawSnapshot[path],addedSub.text);
    assert.equal(subSource.snapshot[path],projected);
    assert.equal(subSource.coreSnapshot[path],projected);
    assert.equal(await subSource.read(path),projected);
  }

  const doc3=core.build({entry:entryPath,files:patchedSub.nextSource.coreSnapshot,dialect:'spectre'});
  assert.equal(doc3.failed,null);
  const bsLevel3=doc3.levels.find(l=>l.title==='RS9_L5_9bit_Bootstrap');
  assert.ok(bsLevel3.svg.includes(addedSub.instanceName));
});

test('fast local rebuild + spliceLocalLevel updates multi-file subcircuits without full project reload',async()=>{
  const wasm=readFileSync(new URL('../../apps/web/vendor/rnl-viewer/core/rnl_runtime_wasm.wasm',import.meta.url));
  const core=await loadCore(wasm);
  const lib=JSON.parse(readFileSync(new URL('../../lib/pipetisar-real/library.json',import.meta.url),'utf8'));
  const cell=lib.cells.find(c=>c.id==='TB_PIPE_RS9_N06');
  const view=cell.views.find(v=>v.id==='schematic');
  const snapshot=Object.create(null);
  for(const rel of view.files){
    snapshot['/'+rel]=readFileSync(new URL('../../'+rel,import.meta.url),'utf8');
  }
  for(const [logical,canonical] of Object.entries(view.aliases||{})){
    snapshot['/'+logical]=snapshot['/'+canonical];
  }
  const entryPath='/'+view.entry;
  const baseSource={
    name:view.entry,
    path:entryPath,
    aliases:view.aliases,
    snapshot,
    files:new Map(Object.entries(snapshot).map(([k,v])=>[k,()=>new Blob([v],{type:'text/plain'})])),
    open:async()=>({path:entryPath,text:snapshot[entryPath]}),
    read:async p=>snapshot[p]??null,
  };

  // Verify stubNetlistForFastBuild strips body statements while preserving subckt declarations & external symbol
  const stub=stubNetlistForFastBuild(BOOTSTRAP_TEXT,{keepIncludes:true});
  assert.match(stub,/subckt RS9_L5_9bit_Bootstrap/);
  assert.match(stub,/ends RS9_L5_9bit_Bootstrap/);
  assert.match(stub,/@DEFINE-SYMBOL/);
  assert.match(stub,/# @SET-SYMBOL %block_symbol;/);
  assert.doesNotMatch(stub,/\bM9\b/);
  assert.doesNotMatch(stub,/@WIRE/);
  assert.ok(stub.length<BOOTSTRAP_TEXT.length/4);

  // Leading `include "..."` must never land on line 1 (SPICE title card swallows line 1)
  const incStub=stubNetlistForFastBuild('// Generated for: spectre\ninclude "first.scs"\nsimulator lang=spectre\n',{keepIncludes:true});
  assert.match(incStub.split('\n')[0],/^\/\//,'Line 1 of stub must stay a comment so leading include is parsed');
  assert.match(incStub,/include "first\.scs"/);

  const tFull0=performance.now();
  const fullDoc=core.build({entry:entryPath,files:upgradeRnlFiles03To04(snapshot),dialect:'spectre'});
  const fullMs=performance.now()-tFull0;
  assert.equal(fullDoc.failed,null);
  assert.ok(fullDoc.levels.length>10);

  // Verify 100% byte-for-byte identical SVG (zero diagonal wires or fallback symbols)
  // across top-level, mid-level, and leaf levels when using buildFocusedSource!
  for(const targetTitle of [null,'L3_stage1_flash4_FS2','RS9_L5_9bit_Bootstrap']){
    const lvlIdx=targetTitle===null?0:fullDoc.levels.findIndex(l=>l.title===targetTitle);
    assert.ok(lvlIdx>=0,`Level ${targetTitle||'(top)'} must exist`);
    const lvl=fullDoc.levels[lvlIdx];
    const fIdx=lvl.lines?lvl.lines[0]:0;
    const fObj=fullDoc.files[fIdx];
    const fResolved=resolveDocFilePath(fullDoc,fObj);
    const patchedId=patchSourceSnapshot(baseSource,{
      doc:fullDoc,
      fileIndex:fIdx,
      targetPath:fResolved,
      rawPath:fObj.path,
      nextText:fObj.text,
    });
    const focusedId=buildFocusedSource(patchedId.nextSource,{
      editedPath:fResolved,
      nextText:fObj.text,
      updatedKeys:patchedId.updatedKeys,
    });
    const localIdDoc=core.build({entry:focusedId.path,files:focusedId.coreSnapshot||upgradeRnlFiles03To04(focusedId.snapshot),dialect:'spectre'});
    assert.equal(localIdDoc.failed,null);
    assert.deepEqual(localIdDoc.diagnostics.filter(d=>d.severity==='error'||d.severity==='fatal'),[]);
    const localIdLv=localIdDoc.levels.find(l=>l.title===lvl.title&&l.kind===lvl.kind);
    assert.ok(localIdLv);
    assert.equal(localIdLv.svg,lvl.svg,`Focused local build for ${lvl.title} must match full-project SVG byte-for-byte`);
  }

  // Edit intermediate hierarchical subcircuit L3_stage1_flash4_FS2 (which has child `opens` links!)
  const l3Idx=fullDoc.levels.findIndex(l=>l.title==='L3_stage1_flash4_FS2');
  assert.ok(l3Idx>0);
  const l3FileIdx=fullDoc.levels[l3Idx].lines[0];
  const l3File=fullDoc.files[l3FileIdx];
  const l3Resolved=resolveDocFilePath(fullDoc,l3File);
  const prevOpens=fullDoc.objects.filter(o=>o.level===fullDoc.levels[l3Idx].host&&o.kind==='instance'&&o.opens!=null);
  assert.ok(prevOpens.length>0,'L3 subcircuit should have descendable child instances');

  const res=BUILTIN_DEVICES.find(d=>d.id==='resistor');
  const added=addInstance(l3File.text,{
    scopeName:'L3_stage1_flash4_FS2',
    prefix:res.prefix,
    model:res.model,
    ports:res.ports,
    params:res.params,
    x:100,
    y:100,
    orient:'R0',
    symbolId:res.symbolId,
    symbolDef:res.symbolDef,
  });

  const patched=patchSourceSnapshot(baseSource,{
    doc:fullDoc,
    fileIndex:l3FileIdx,
    targetPath:l3Resolved,
    rawPath:l3File.path,
    nextText:added.text,
  });
  // Unchanged files reuse exact Blob factory references in filesMap
  assert.equal(patched.nextSource.files.get(entryPath),baseSource.files.get(entryPath));

  const focused=buildFocusedSource(patched.nextSource,{
    editedPath:l3Resolved,
    nextText:added.text,
    updatedKeys:patched.updatedKeys,
  });
  assert.ok(focused);

  const tFast0=performance.now();
  const localDoc=core.build({entry:focused.path,files:focused.coreSnapshot,dialect:'spectre'});
  const fastMs=performance.now()-tFast0;
  assert.equal(localDoc.failed,null);
  assert.equal(localDoc.diagnostics.filter(d=>d.severity==='error'||d.severity==='fatal').length,0);

  // Full build of mutated snapshot must also match spliced SVG byte-for-byte!
  const fullMutatedDoc=core.build({entry:entryPath,files:patched.nextSource.coreSnapshot,dialect:'spectre'});
  assert.equal(fullMutatedDoc.failed,null);

  const spliced=spliceLocalLevel(fullDoc,localDoc,{
    levelIndex:l3Idx,
    fileIndex:l3FileIdx,
    nextText:added.text,
  });
  assert.ok(spliced);
  assert.equal(spliced.levels.length,fullDoc.levels.length,'All project levels remain intact');
  assert.equal(spliced.files[l3FileIdx].text,added.text,'Edited file text updated in place');
  assert.ok(spliced.levels[l3Idx].svg.includes(added.instanceName),'New instance rendered in spliced SVG');
  assert.equal(spliced.levels[l3Idx].svg,fullMutatedDoc.levels[l3Idx].svg,'Spliced mutated SVG must match full rebuild byte-for-byte');

  // Verify remapped hit object indices stay in bounds and descendable child `opens` survive
  for(const h of spliced.levels[l3Idx].hits){
    for(const oid of h.objects){
      assert.ok(oid>=0&&oid<spliced.objects.length,'Remapped hit object index must be valid');
    }
  }
  const sampleChild=prevOpens[0];
  const splicedChild=spliced.objects.find(o=>o.level===spliced.levels[l3Idx].host&&o.kind==='instance'&&o.name===sampleChild.name);
  assert.equal(splicedChild?.opens,sampleChild.opens,'Child subcircuit descent target preserved');
  assert.ok(fastMs<fullMs,'Local focused build must be faster than full-project rebuild');
});

test('classifyCanvasDoubleClick routes edit/probe, subcircuit, Verilog-A, non-descendable source jump, and blank canvas',()=>{
  const doc={
    files:[
      {path:'/top.scs',text:'simulator lang=spectre\nXSUB (a b) SUBCELL\nXVA (a b) VA_MOD\nM1 (a b 0 0) nch w=1u l=100n\n'},
      {path:'/included_top.scs',text:'// included top-level devices\nR_INC (a b) resistor \\\n  r=2k\n'},
    ],
    levels:[
      {
        host:0,
        kind:'file',
        title:'top',
        lines:null,
        hits:[
          {kind:'box',points:[[10,10],[30,30]],objects:[0]},
          {kind:'label',points:[[35,10],[55,18]],objects:[0]},
          {kind:'box',points:[[60,10],[80,30]],objects:[1]},
          {kind:'box',points:[[110,10],[130,30]],objects:[2]},
          {kind:'label',points:[[135,10],[155,18]],objects:[2]},
          {kind:'box',points:[[160,10],[180,30]],objects:[3]},
          {kind:'box',points:[[210,10],[230,30]],objects:[4]},
          {kind:'wire',points:[[10,60],[100,60]],objects:[5]},
          {kind:'label',points:[[10,70],[40,80]],objects:[5]},
        ],
      },
      {host:1,kind:'subckt',title:'SUBCELL',lines:[0,10,15],hits:[]},
    ],
    objects:[
      {kind:'instance',name:'XSUB',level:0,level_title:'top',lines:[0,2,2],opens:1},
      {kind:'instance',name:'XVA',level:0,level_title:'top',lines:[0,3,3],opens:null},
      {kind:'instance',name:'M1',level:0,level_title:'top',lines:[0,4,4],opens:null},
      {kind:'instance',name:'R_INC',level:0,level_title:'top',lines:[1,2,3],opens:null},
      {kind:'usage',name:'gnd1',level:0,level_title:'top',lines:null,opens:null},
      {kind:'net',name:'a',level:0,level_title:'top',lines:null,opens:null},
    ],
    spans:[
      {object:2,file:0,line:4,col:1,len:2,kind:'name'},
      {object:3,file:1,line:2,col:1,len:5,kind:'name'},
    ],
  };
  const view={x:0,y:0,k:1};
  const isVerilogAInstance=k=>k===1;
  const run=(point,extra={})=>classifyCanvasDoubleClick({
    doc,
    levelIndex:0,
    view,
    point,
    boxAt,
    hitsAt,
    isVerilogAInstance,
    ...extra,
  });

  // 1. Edit tools (W/I/M/L), post-tool cooldown, and probe mode swallow dblclick everywhere.
  for(const tool of ['wire','place','move','label']){
    assert.deepEqual(run({x:20,y:20},{tool}),{action:'swallow',reason:'edit-tool'});
    assert.deepEqual(run({x:70,y:20},{tool}),{action:'swallow',reason:'edit-tool'});
    assert.deepEqual(run({x:120,y:20},{tool}),{action:'swallow',reason:'edit-tool'});
  }
  assert.deepEqual(run({x:120,y:20},{suppressDblClick:true}),{action:'swallow',reason:'edit-tool'});
  assert.deepEqual(run({x:20,y:20},{probeActive:true}),{action:'swallow',reason:'probe'});
  assert.deepEqual(run({x:120,y:20},{probeActive:true}),{action:'swallow',reason:'probe'});

  // 2. Descendable subcircuit descends on both symbol box and text label.
  assert.deepEqual(run({x:20,y:20}),{action:'descend',objectIndex:0,via:'box'});
  assert.deepEqual(run({x:45,y:14}),{action:'descend',objectIndex:0,via:'label'});

  // 3. Verilog-A instance yields to Verilog-A code jump.
  assert.deepEqual(run({x:70,y:20}),{action:'veriloga',objectIndex:1,via:'box'});

  // 4. Other non-descendable instances jump to source editor at exact file & line range (box or label).
  const mosBox=run({x:120,y:20});
  assert.equal(mosBox.action,'source');
  assert.equal(mosBox.objectIndex,2);
  assert.deepEqual(mosBox.location,{
    objectIndex:2,
    instanceName:'M1',
    fileIndex:0,
    startLine:4,
    endLine:4,
    nameCol:1,
    nameLen:2,
  });
  const mosLabel=run({x:145,y:14});
  assert.equal(mosLabel.action,'source');
  assert.equal(mosLabel.objectIndex,2);
  assert.equal(mosLabel.via,'label');

  // Cross-file top-level include instance resolves to declaring fileIndex 1 and multi-line range 2..3.
  const crossFile=run({x:170,y:20});
  assert.equal(crossFile.action,'source');
  assert.equal(crossFile.location.fileIndex,1);
  assert.equal(crossFile.location.startLine,2);
  assert.equal(crossFile.location.endLine,3);

  // 5. Blank canvas, virtual usages, wires, and net labels swallow dblclick (fit() disabled).
  assert.deepEqual(run({x:350,y:350}),{action:'swallow',reason:'blank'});
  assert.deepEqual(run({x:220,y:20}),{action:'swallow',reason:'non-instance-box'});
  assert.deepEqual(run({x:50,y:60}),{action:'swallow',reason:'blank'});
  assert.deepEqual(run({x:25,y:75}),{action:'swallow',reason:'blank'});
});

test('classifyCanvasDoubleClick descends into subcircuits defined in another file via FileChild.host',()=>{
  const doc={
    files:[
      {path:'/top.scs',text:'I0 (a b) SUB\nM0 (a b 0 0) nch\nXVA (a b) VA_MOD\nIEXT (a b) missing\n'},
      {path:'/sub.scs',text:'subckt SUB a b\nends SUB\n'},
    ],
    levels:[
      {
        host:0,
        kind:'file',
        title:'top',
        hits:[],
        children:[
          {instance:'I0',master:'SUB',level:null,host:1},
          {instance:'M0',master:'nch',level:null},
          {instance:'XVA',master:'VA_MOD',level:null,host:5},
          {instance:'IEXT',master:'missing',level:null},
        ],
      },
      {host:1,kind:'subckt',title:'SUB',hits:[],children:[]},
    ],
    objects:[
      {kind:'instance',name:'I0',level:0,opens:null,lines:[0,1,1]},
      {kind:'instance',name:'M0',level:0,opens:null,lines:[0,2,2]},
      {kind:'instance',name:'XVA',level:0,opens:null,lines:[0,3,3]},
      {kind:'instance',name:'IEXT',level:0,opens:null,lines:[0,4,4]},
    ],
    spans:[],
  };
  const view={x:0,y:0,k:1};
  const run=(objectIndex,via='box')=>classifyCanvasDoubleClick({
    doc,
    levelIndex:0,
    view,
    point:{x:0,y:0},
    boxAt:via==='box'?()=>({objects:[objectIndex]}):null,
    hitsAt:via==='label'?()=>({hits:[{kind:'label',objects:[objectIndex]}]}):null,
    isVerilogAInstance:k=>k===2,
  });

  // A subcircuit defined in an included file has opens:null but a FileChild.host target.
  assert.deepEqual(run(0),{action:'descend',objectIndex:0,via:'box'});
  assert.deepEqual(run(0,'label'),{action:'descend',objectIndex:0,via:'label'});
  // Primitive/symbol-only instance without a local or external definition still opens source.
  assert.equal(run(1).action,'source');
  // Verilog-A behavior still yields to the Verilog-A viewer even when its module is in another file.
  assert.deepEqual(run(2),{action:'veriloga',objectIndex:2,via:'box'});
  // An unresolved master (no host) must not be mistaken for a cross-file subcircuit.
  assert.equal(run(3).action,'source');
});

test('computeSourceSelection, computeTextareaScrollTop, and formatSourceLocationBadge handle CRLF, multiline, and fallback matching',()=>{
  const crlfText='simulator lang=spectre\r\n// comment\r\nM1 (d g s b) nch \\\r\n  w=1u l=100n\r\nR0 (a b) resistor r=1k\r\n';
  const norm=crlfText.replace(/\r\n?/g,'\n');

  const multi=computeSourceSelection(crlfText,{startLine:3,endLine:4,instanceName:'M1'});
  assert.ok(multi);
  assert.equal(multi.startLine,3);
  assert.equal(multi.endLine,4);
  assert.equal(norm.slice(multi.startOffset,multi.endOffset),'M1 (d g s b) nch \\\n  w=1u l=100n');

  const single=computeSourceSelection(crlfText,{startLine:5,endLine:5,instanceName:'R0'});
  assert.ok(single);
  assert.equal(norm.slice(single.startOffset,single.endOffset),'R0 (a b) resistor r=1k');

  // Fallback by instanceName when line numbers are missing (captures continuation lines too).
  const fallback=computeSourceSelection(crlfText,{startLine:null,endLine:null,instanceName:'M1'});
  assert.ok(fallback);
  assert.equal(fallback.startLine,3);
  assert.equal(fallback.endLine,4);
  assert.equal(norm.slice(fallback.startOffset,fallback.endOffset),'M1 (d g s b) nch \\\n  w=1u l=100n');

  // Scroll clamping keeps target line in upper third within valid bounds.
  assert.equal(computeTextareaScrollTop({line:1,lineHeight:20,paddingTop:10,clientHeight:420,scrollHeight:2000}),0);
  assert.equal(computeTextareaScrollTop({line:30,lineHeight:20,paddingTop:10,clientHeight:420,scrollHeight:2000}),450);
  assert.equal(computeTextareaScrollTop({line:100,lineHeight:20,paddingTop:10,clientHeight:420,scrollHeight:1000}),580);

  assert.equal(formatSourceLocationBadge({instanceName:'M1',startLine:3,endLine:4}),'M1 (L3–4)');
  assert.equal(formatSourceLocationBadge({instanceName:'R0',startLine:5,endLine:5}),'R0 (L5)');
  assert.equal(formatSourceLocationBadge({instanceName:'R0',startLine:null,endLine:null}),'R0');
});

test('real RNL WASM multi-file build resolves cross-file included instance lines for double-click source jump',async()=>{
  const wasm=readFileSync(new URL('../../apps/web/vendor/rnl-viewer/core/rnl_runtime_wasm.wasm',import.meta.url));
  const core=await loadCore(wasm);
  const topText=[
    '// test top-level circuit',
    '// @RNL(type="header") { @VERSION("0.4"); @USE-PACKAGE(name="rnl-std-all", version="0.4") }',
    'simulator lang=spectre',
    'include "sub.scs"',
    'include "extra_top.scs"',
    'XSUB (in mid) SUB_BUF',
    'R0 (in out) resistor r=1k',
    'XEXT (mid out) UNDEF_SUB',
    '// @RNL {',
    '// %sym_box = @DEFINE-SYMBOL(box=[-2,-1.5,2,1.5]) { %p1 = (-2,0) @PIN(terminal=1, direction="left"); %p2 = (2,0) @PIN(terminal=2, direction="right"); (-2,-1.5) @RECTANGLE(width=4,height=3); ? @TEXT("${name}",key="name",halign="middle") => @PLACE(0,2.5) };',
    '// #"R0" @SET-SYMBOL %sym_box; #"R0" @PLACE(12,0);',
    '// #"C_INC" @SET-SYMBOL %sym_box; #"C_INC" @PLACE(24,0);',
    '// #"XEXT" @SET-SYMBOL %sym_box; #"XEXT" @PLACE(36,0);',
    '// #"XSUB" @PLACE(0,0)',
    '// }',
    '',
  ].join('\n');
  const subText=[
    '// subcircuit file',
    '// @RNL(type="header") { @VERSION("0.4"); @USE-PACKAGE(name="rnl-std-all", version="0.4") }',
    'simulator lang=spectre',
    'subckt SUB_BUF (a b)',
    'R_IN (a b) resistor r=500',
    '// @RNL {',
    '// %sub_sym = @DEFINE-SYMBOL(box=[-2,-1.5,2,1.5]) { %p1 = (-2,0) @PIN(terminal=1, direction="left"); %p2 = (2,0) @PIN(terminal=2, direction="right"); (-2,-1.5) @RECTANGLE(width=4,height=3); ? @TEXT("${name}",key="name",halign="middle") => @PLACE(0,2.5) };',
    '// # @SET-SYMBOL %sub_sym;',
    '// #"R_IN" @SET-SYMBOL %sub_sym; #"R_IN" @PLACE(0,0)',
    '// }',
    'ends SUB_BUF',
    '',
  ].join('\n');
  const extraText=[
    '// included top-level passive file',
    'simulator lang=spectre',
    '// top-level included passive',
    'C_INC (out 0) capacitor c=1p',
    '',
  ].join('\n');
  const built=core.build({
    entry:'/top.scs',
    files:{'/top.scs':topText,'/sub.scs':subText,'/extra_top.scs':extraText},
    dialect:'spectre',
  });
  assert.equal(built.failed,null);
  assert.deepEqual(built.diagnostics.filter(d=>d.severity==='error'||d.severity==='fatal'),[]);

  const lv=built.levels[0];
  const view={x:0,y:0,k:1};
  const centerOf=name=>{
    const idx=built.objects.findIndex(o=>o.kind==='instance'&&o.level===lv.host&&o.name===name);
    assert.ok(idx>=0,`missing instance ${name}`);
    const box=lv.hits.find(h=>h.kind==='box'&&h.objects.includes(idx));
    assert.ok(box,`missing hit box for ${name}`);
    return {idx,pt:{x:(box.points[0][0]+box.points[1][0])/2,y:(box.points[0][1]+box.points[1][1])/2}};
  };

  // XSUB is descendable (both symbol box and outside name label)
  const xsub=centerOf('XSUB');
  const dSub=classifyCanvasDoubleClick({doc:built,levelIndex:0,view,point:xsub.pt,boxAt,hitsAt});
  assert.equal(dSub.action,'descend');
  assert.equal(dSub.objectIndex,xsub.idx);
  assert.equal(dSub.via,'box');
  const xsubLabel=lv.hits.find(h=>h.kind==='label'&&h.objects.includes(xsub.idx));
  assert.ok(xsubLabel,'expected XSUB name label hit');
  const xsubLabelPt={x:(xsubLabel.points[0][0]+xsubLabel.points[1][0])/2,y:(xsubLabel.points[0][1]+xsubLabel.points[1][1])/2};
  const dSubLabel=classifyCanvasDoubleClick({doc:built,levelIndex:0,view,point:xsubLabelPt,boxAt,hitsAt});
  assert.equal(dSubLabel.action,'descend');
  assert.equal(dSubLabel.objectIndex,xsub.idx);
  assert.equal(dSubLabel.via,'label');

  // R0 is non-descendable in /top.scs line 7
  const r0=centerOf('R0');
  const dR0=classifyCanvasDoubleClick({doc:built,levelIndex:0,view,point:r0.pt,boxAt,hitsAt});
  assert.equal(dR0.action,'source');
  assert.equal(dR0.objectIndex,r0.idx);
  assert.equal(resolveDocFilePath(built,built.files[dR0.location.fileIndex]),'/top.scs');
  assert.equal(dR0.location.startLine,7);
  const r0Sel=computeSourceSelection(built.files[dR0.location.fileIndex].text,dR0.location);
  assert.equal(built.files[dR0.location.fileIndex].text.slice(r0Sel.startOffset,r0Sel.endOffset),'R0 (in out) resistor r=1k');

  // XEXT is an unresolved subcircuit instance in /top.scs line 8 -> opens source at line 8
  const xext=centerOf('XEXT');
  const dXext=classifyCanvasDoubleClick({doc:built,levelIndex:0,view,point:xext.pt,boxAt,hitsAt});
  assert.equal(dXext.action,'source');
  assert.equal(dXext.objectIndex,xext.idx);
  assert.equal(resolveDocFilePath(built,built.files[dXext.location.fileIndex]),'/top.scs');
  assert.equal(dXext.location.startLine,8);
  const xextSel=computeSourceSelection(built.files[dXext.location.fileIndex].text,dXext.location);
  assert.equal(built.files[dXext.location.fileIndex].text.slice(xextSel.startOffset,xextSel.endOffset),'XEXT (mid out) UNDEF_SUB');

  // C_INC is declared in included /extra_top.scs line 4 (different fileIndex from /top.scs)
  const cinc=centerOf('C_INC');
  const dCinc=classifyCanvasDoubleClick({doc:built,levelIndex:0,view,point:cinc.pt,boxAt,hitsAt});
  assert.equal(dCinc.action,'source');
  assert.equal(dCinc.objectIndex,cinc.idx);
  assert.equal(resolveDocFilePath(built,built.files[dCinc.location.fileIndex]),'/extra_top.scs');
  assert.equal(dCinc.location.startLine,4);
  const cSel=computeSourceSelection(built.files[dCinc.location.fileIndex].text,dCinc.location);
  assert.equal(built.files[dCinc.location.fileIndex].text.slice(cSel.startOffset,cSel.endOffset),'C_INC (out 0) capacitor c=1p');

  // resolveInstanceSourceLocation returns null for non-instance objects
  const netIdx=built.objects.findIndex(o=>o.kind==='net');
  assert.equal(resolveInstanceSourceLocation(built,netIdx,0),null);

  // Blank space far from all symbols swallows dblclick instead of fit()
  const dBlank=classifyCanvasDoubleClick({doc:built,levelIndex:0,view,point:{x:-9999,y:-9999},boxAt,hitsAt});
  assert.deepEqual(dBlank,{action:'swallow',reason:'blank'});
});
