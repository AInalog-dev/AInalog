import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,readFileSync} from 'node:fs';
import {loadCore} from '../../apps/web/vendor/rnl-viewer/core/core.js';
import {resolveImportedSchematic} from '../../apps/web/studio/import-actions.js';
import {summarizeSolvedDocument} from '../../apps/web/studio/rnl-autolayout/prepare.js';

const core=await loadCore(readFileSync(new URL('../../apps/web/vendor/rnl-viewer/core/rnl_runtime_wasm.wasm',import.meta.url)));
function compile(text,dialect='spectre'){
  const entry=dialect==='spectre'?'/divider.scs':'/stage.sp';
  const doc=core.build({entry,files:{[entry]:text},dialect});
  assert.ok(!doc.failed,doc.failed);
  assert.deepEqual(doc.diagnostics.filter(d=>d.severity==='error'),[]);
  return doc;
}
const draft=`// Divider
// @RNL(type="header") { @VERSION("0.4"); @USE-PACKAGE(name="rnl-std-all", version="0.4") }
simulator lang=spectre
V1 (in 0) vsource dc=1
R1 (in out) resistor r=1k
R2 (out 0) resistor r=1k
// @RNL { #R1 @TEXT("upper", key="role") }
`;

test('Agent iteration keeps semantic comments and never persists solver geometry',async()=>{
  const doc=compile(draft);
  const result=await resolveImportedSchematic({
    payload:{iterationDraft:true,text:draft,fileName:'divider.scs'},doc,
    solverOverride:()=>assert.fail('no solver during iteration'),
  });
  assert.equal(result.text,draft);
  assert.equal(result.mode,'draft');
  assert.equal(summarizeSolvedDocument(doc).unplacedInstances,3);
  const partial=compile(draft+`// @RNL { #V1 @PLACE(-12,0); #R1 @PLACE(0,5); #R2 @PLACE(0,-5); &out @WIRE {#R1:2 #R2:1} }
`);
  const stats=summarizeSolvedDocument(partial);
  assert.equal(stats.unplacedInstances,0);
  assert.equal(stats.wireSegments,1);
  assert.equal(stats.unrouted,2);
});

const skill=new URL('../../../spiceowl/skills/rnl-syntax/SKILL.md',import.meta.url);
test('sibling SpiceOwl syntax reference compiles with the bundled RNL runtime',{skip:!existsSync(skill)},()=>{
  const blocks=[...readFileSync(skill,'utf8').matchAll(/```(?:spectre|spice)\r?\n([\s\S]*?)```/g)].map(m=>m[1]);
  assert.equal(blocks.length,4);
  const [source,spice,geometry,symbol]=blocks;
  assert.equal(summarizeSolvedDocument(compile(source)).unplacedInstances,3);
  compile(spice,'spice');
  for(const text of [source+geometry,source+geometry+symbol]){
    const stats=summarizeSolvedDocument(compile(text));
    assert.equal(stats.placedInstances,3);
    assert.equal(stats.unplacedInstances,0);
    assert.equal(stats.wireSegments,3);
    assert.equal(stats.unrouted,0);
  }
});
