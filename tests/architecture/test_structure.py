"""Application packaging and entrypoint integrity; no model/EDA/network calls."""
import json
from pathlib import Path
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'tools/dev'))
import build
from check_structure import check


class StructureTests(unittest.TestCase):
    def test_shared_dependencies_and_boundaries(self):
        self.assertEqual(check()['status'], 'passed')

    def test_generated_web_routes_and_assets_are_deterministic(self):
        first = build.web_payload()
        second = build.web_payload()
        self.assertEqual(first, second)
        for path in [
            'index.html',
            'studio/index.html',
            'vendor/rnl-viewer/index.html',
            'demo/main.js',
            'remote/ai-slot.js',
            'remote/spiceowl-ai.js',
            'modules/simulation/spiceowl-panel.js',
            'modules/waveforms/panel.js',
            'modules/workspace/context.js',
        ]:
            self.assertIn(path, first)
        self.assertIn(b'../modules/waveforms/panel.js', first['waveforms/panel.js'])
        self.assertNotIn(b'waveformAPI', first['modules/waveforms/panel.js'])
        manifest = json.loads(first['asset-manifest.json'])
        for row in manifest['files']:
            self.assertEqual(build.sha(first[row['path']]), row['sha256'])
        self.assertFalse(any(row['source'].startswith('submodules/') for row in manifest['files']))
        self.assertFalse(any(name.startswith('submodules/') or name == '.gitmodules' for name in first))

    def test_build_refuses_unmanaged_destination_and_preserves_user_file(self):
        with tempfile.TemporaryDirectory() as tmp:
            p = Path(tmp) / 'existing'
            p.mkdir()
            (p / 'my-file').write_text('keep')
            with self.assertRaises(ValueError):
                build.build('web', p)
            self.assertEqual((p / 'my-file').read_text(), 'keep')


if __name__ == '__main__':
    unittest.main()
