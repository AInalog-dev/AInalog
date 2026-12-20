import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,dirname,resolve} from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {loadCore} from '../../apps/web/vendor/rnl-viewer/core/core.js';
import {createLibraryClient} from '../../apps/web/library/model.js';

const root=resolve(dirname(fileURLToPath(import.meta.url)),'../..');
const entry='lib/synthetic/cell/schematic/view.scs',logical='lib/synthetic/cell/schematic/support/device.scs',canonical='lib/packages/synthetic/device.scs';
const text=readFileSync(join(root,'apps/web/demo/rc.scs'),'utf8').replace('simulator lang=spectre','simulator lang=spectre\ninclude "support/device.scs"').replace('R0 (in out) resistor r=1k','R0 (in out) shared_resistor r=1k');
const dependency='simulator lang=spectre\nsubckt shared_resistor p n\nparameters r=1k\nR_DEP (p n) resistor r=r\nends shared_resistor\n';
const view={kind:'rnl',entry,files:[entry,canonical],aliases:{[logical]:canonical},level:'@top'};

test('canonical alias closure renders exactly the same geometry and SVG as copied sources',async()=>{
  const core=await loadCore(readFileSync(join(root,'apps/web/vendor/rnl-viewer/core/rnl_runtime_wasm.wasm')));
  const data=new Map([[entry,text],[canonical,dependency]]),requested=[];
  const client=createLibraryClient({baseURL:'https://example.test/',fetcher:async url=>{const path=url.pathname.slice(1);requested.push(path);return new Response(data.get(path)||'',{status:data.has(path)?200:404});}});
  const bundle=await client.loadView(view),before=core.build({entry:'/'+entry,files:{['/'+entry]:text,['/'+logical]:dependency},svg:true,auto_include:false});
  const after=core.build({entry:'/'+entry,files:bundle.source.snapshot,svg:true,auto_include:false});
  assert.deepEqual(requested,[entry,canonical]);assert.equal(after.failed,null);assert.deepEqual(after.diagnostics,before.diagnostics);
  assert.deepEqual(after.levels.map(level=>({title:level.title,svg:level.svg,hits:level.hits})),before.levels.map(level=>({title:level.title,svg:level.svg,hits:level.hits})));
  assert.equal(after.levels[0].empty,false);
});

test('CI reconstructs aliases without reading virtual files and rejects authority conflicts',()=>{
  const folder=mkdtempSync(join(tmpdir(),'circuitgit-alias-ci-'));
  try{
    for(const [path,content] of [[entry,text],[canonical,dependency]]){mkdirSync(dirname(join(folder,path)),{recursive:true});writeFileSync(join(folder,path),content);}
    assert.equal(existsSync(join(folder,logical)),false);
    const inventory={status:'passed',source_commit:'a'.repeat(40),rnl_views:[{...view,library_id:'synthetic',cell_id:'cell',view_id:'schematic'}]};
    const input=join(folder,'input.json'),output=join(folder,'output.json');writeFileSync(input,JSON.stringify(inventory));
    const command=()=>spawnSync(process.execPath,[join(root,'tools/ci/rnl-check.mjs'),folder,input,output],{encoding:'utf8',timeout:30000});
    let result=command();assert.equal(result.status,0,result.stderr);let report=JSON.parse(readFileSync(output,'utf8'));assert.equal(report.status,'passed');assert.ok(report.views[0].geometry_hits>0);
    inventory.rnl_views[0].aliases={[entry]:canonical};writeFileSync(input,JSON.stringify(inventory));result=command();assert.equal(result.status,1);report=JSON.parse(readFileSync(output,'utf8'));assert.equal(report.views[0].status,'failed');assert.match(report.views[0].error,/不能覆盖/);
    inventory.rnl_views[0].aliases={[logical]:'lib/packages/synthetic/absent.scs'};writeFileSync(input,JSON.stringify(inventory));result=command();assert.equal(result.status,1);assert.match(JSON.parse(readFileSync(output,'utf8')).views[0].error,/权威文件/);
  }finally{rmSync(folder,{recursive:true,force:true});}
});


test('diamond references render one definition, retain both raw imports and identify child changes',async()=>{
  const {projectSource,designHash,wireSource}=await import('../../apps/web/studio/reference-source.js');
  const {patchSourceSnapshot}=await import('../../apps/web/studio/schematic-editor/source-patch.js');
  const core=await loadCore(readFileSync(join(root,'apps/web/vendor/rnl-viewer/core/rnl_runtime_wasm.wasm')));
  const header='// test\nsimulator lang=spectre\n';
  const snapshot={
    '/top.scs':header+'include "A.scs"\ninclude "B.scs"\nX1 (a b) A\nX2 (a b) B\n',
    '/C.scs':header+'subckt C p n\nR1 (p n) resistor r=1k\nends C\n',
  };
  for(const n of ['A','B'])snapshot['/'+n+'.scs']=header+'include "C.scs"\nsubckt '+n+' p n\nXC (p n) C\nends '+n+'\n';
  const source=projectSource({path:'/top.scs',snapshot});
  const doc=core.build({entry:source.path,files:source.snapshot,auto_include:false});
  assert.deepEqual(doc.levels.map(l=>l.title),['top.scs','C','A','B']);
  assert.equal(doc.diagnostics.filter(x=>x.severity==='error').length,0);
  const {nextSource}=patchSourceSnapshot(source,{targetPath:'/C.scs',fileIndex:2,nextText:snapshot['/C.scs'].replace('1k','2k')});
  const before=wireSource(source),after=wireSource(nextSource);
  assert.equal(before.netlist_text,after.netlist_text);
  assert.equal(after.support_files['B.scs'],snapshot['/B.scs']);
  const design=await designHash(before.netlist_text,before.support_files);
  const changed=await designHash(after.netlist_text,after.support_files);
  assert.notEqual(design,changed);
  const {buildOnboardingProbeManifest}=await import('../../modules/waveforms/onboarding-probe.js');
  const hash=await designHash(before.netlist_text);
  const bindings={
    'input.scs':{children:{X1:'A.scs',X2:'B.scs'}},
    'A.scs':{children:{XC:'C.scs'}},'B.scs':{children:{XC:'C.scs'}},
    'C.scs':{cell:'C',nets:['p','n'],instances:['R1']},
  };
  const signals=['X1.XC.p','X2.XC.p','X3.XC.p'].map(id=>({id,status:'available',unit:'V',psf_name:id}));
  const manifest=designSha256=>buildOnboardingProbeManifest({bindings,catalog:{signals},
    scope:{source_sha256:hash,design_sha256:design},
    hostContext:{file:{path:source.path,currentTextSha256:hash,designSha256}}});
  assert.deepEqual(manifest(design).objects.map(o=>o.selector.occurrence_path),[['X1','XC'],['X2','XC']]);
  assert.equal(manifest(changed).status,'unmapped');
  assert.throws(()=>projectSource({path:'/top.scs',snapshot:{...snapshot,'/C.scs':'include "A.scs"'}}),/循环/);
});
