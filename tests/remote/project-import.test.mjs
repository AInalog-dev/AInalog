import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isCircuitFileName,
  normalizeRelativePath,
  scoreEntryCandidate,
  prepareLocalImportFiles,
  selectImportEntry,
  buildImportedRnlSource,
  formatSshImportError,
} from '../../apps/web/studio/project-import.js';
import { snapshotActiveSource } from '../../apps/web/studio/source-snapshot.js';

test('local import path normalization and sensitivity filter reject unsafe files',()=>{
  assert.equal(isCircuitFileName('tb_sar.scs'),true);
  assert.equal(isCircuitFileName('sub/opamp.SP'),true);
  assert.equal(isCircuitFileName('diagram.png'),false);
  assert.equal(isCircuitFileName('.env'),false);
  assert.equal(isCircuitFileName('id_rsa.txt'),false);
  assert.equal(isCircuitFileName('my_secret.scs'),false);
  assert.equal(normalizeRelativePath('my_adc\\sub\\comp.scs'),'my_adc/sub/comp.scs');
  assert.equal(normalizeRelativePath('../escape.scs'),null);
  assert.equal(normalizeRelativePath('.git/config'),null);
  assert.equal(normalizeRelativePath('dir/private.key'),null);
});

test('prepareLocalImportFiles strips shared folder prefix and ranks top-level testbench first',()=>{
  const bundle=prepareLocalImportFiles([
    {path:'sar_project/models/corner.inc',text:'// corner'},
    {path:'sar_project/sub/comp.scs',text:'subckt COMP in out\nends COMP\n'},
    {path:'sar_project/TB_SAR_TOP.scs',text:'simulator lang=spectre\ninclude "sub/comp.scs"\n'},
    {path:'sar_project/.env',text:'SECRET=1'},
    {path:'sar_project/photo.png',text:'binary'},
  ]);
  assert.equal(bundle.projectName,'sar_project');
  assert.equal(bundle.defaultEntry,'TB_SAR_TOP.scs');
  assert.equal(bundle.candidates.length,3);
  assert(scoreEntryCandidate('TB_SAR_TOP.scs')>scoreEntryCandidate('models/corner.inc'));

  const chosen=selectImportEntry({
    filesByPath:bundle.filesByPath,
    entryPath:bundle.defaultEntry,
    projectName:bundle.projectName,
  });
  assert.equal(chosen.fileName,'TB_SAR_TOP.scs');
  assert.equal(Object.keys(chosen.supportFiles).sort().join(','),'models/corner.inc,sub/comp.scs');
});

test('buildImportedRnlSource creates an RNL source compatible with snapshotActiveSource',async()=>{
  const source=buildImportedRnlSource({
    entryPath:'TB_SAR_TOP.scs',
    fileName:'TB_SAR_TOP.scs',
    text:'simulator lang=spectre\ninclude "sub/comp.scs"\ninclude "/opt/pdk/tech/../models/mos.scs" section=tt_mos\n',
    supportFiles:{'sub/comp.scs':'subckt COMP a b\nends COMP\n'},
  });
  assert.equal(source.path,'/TB_SAR_TOP.scs');
  assert.equal(await source.read('/sub/comp.scs'),'subckt COMP a b\nends COMP\n');
  assert.equal(await source.read('sub/comp.scs'),'subckt COMP a b\nends COMP\n');
  const pdkRaw=await source.read('/opt/pdk/tech/../models/mos.scs');
  const pdkNorm=await source.read('/opt/pdk/models/mos.scs');
  assert.match(pdkRaw,/section tt_mos/);
  assert.match(pdkRaw,/endsection tt_mos/);
  assert.equal(pdkNorm,pdkRaw);
  await assert.rejects(()=>source.read('/missing_local.scs'),/依赖文件未包含/);
  const doc={path:source.path,files:[{path:'TB_SAR_TOP.scs',text:source.snapshot['/TB_SAR_TOP.scs']}]};
  assert.deepEqual(snapshotActiveSource(doc),{
    file_name:'TB_SAR_TOP.scs',
    text:'simulator lang=spectre\ninclude "sub/comp.scs"\ninclude "/opt/pdk/tech/../models/mos.scs" section=tt_mos\n',
  });
});

test('formatSshImportError clearly explains connector upgrade and SSH auth hints',()=>{
  const msg=formatSshImportError(Object.assign(Error('Unknown node write route'),{status:400}));
  assert.match(msg,/版本较旧/);
  assert.match(msg,/本地网表/);
  const preflight=formatSshImportError(Object.assign(Error('无法读取节点。'),{data:{code:'node_unreachable'}}));
  assert.match(preflight,/版本较旧/);
  const auth=formatSshImportError(Error('Permission denied (publickey).'));
  assert.match(auth,/SSH 免密登录/);
});
