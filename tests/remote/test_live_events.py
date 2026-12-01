"""Unit tests for the real-time AI <-> UI workspace event bus, netlist param diff, and MCP sync tool."""

from __future__ import annotations

from pathlib import Path
import sys
import threading
import unittest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'tools' / 'workbench'))

from live_events import WorkspaceEventBus, extract_netlist_param_changes
import mcp_connector


class LiveEventsTests(unittest.TestCase):
    def test_extract_netlist_param_changes_detects_params_devices_and_analyses(self):
        before = """
simulator lang=spectre
parameters VDD=1.8 IBIAS=15u W1=6u L1=0.5u
M1 (n_mir vinp tail 0) nmos_180 w=6u l=0.5u
M2 (vout vinn tail 0) nmos_180 w=6u l=0.5u
tran_step tran stop=100n
"""
        after = """
simulator lang=spectre
parameters VDD=1.8 IBIAS=30u W1=20u L1=0.8u
M1 (n_mir vinp tail 0) nmos_180 w=20u l=0.8u
M2 (vout vinn tail 0) nmos_180 w=20u l=0.8u
Cc (n_mir vout) capacitor c=500f
tran_step tran stop=180n
"""
        changes = extract_netlist_param_changes(before, after)
        by_key = {(c['kind'], c['target'], c.get('param')): c for c in changes}
        self.assertEqual(by_key[('param', 'IBIAS', 'IBIAS')]['before'], '15u')
        self.assertEqual(by_key[('param', 'IBIAS', 'IBIAS')]['after'], '30u')
        self.assertEqual(by_key[('param', 'W1', 'W1')]['after'], '20u')
        self.assertEqual(by_key[('device', 'M1', 'w')]['before'], '6u')
        self.assertEqual(by_key[('device', 'M1', 'w')]['after'], '20u')
        self.assertEqual(by_key[('device', 'Cc', None)]['action'], 'added')
        self.assertEqual(by_key[('analysis', 'tran:tran_step', None)]['action'], 'modified')

    def test_event_bus_publishes_source_diff_and_wakes_waiters(self):
        bus = WorkspaceEventBus(max_events=30)
        bus.record_snapshot('five-t-ota:ota.scs', 'parameters W1=6u\nM1 (a b c 0) nmos w=6u\n')

        received = []
        def waiter():
            received.extend(bus.wait_events(after=0, timeout=2.0))

        t = threading.Thread(target=waiter)
        t.start()
        ev = bus.publish_source_edit(
            project_id='five-t-ota',
            file_path='ota.scs',
            new_text='parameters W1=20u\nM1 (a b c 0) nmos w=20u\n',
            actor='ai',
        )
        t.join(timeout=2.0)

        self.assertEqual(ev['seq'], 1)
        self.assertEqual(ev['kind'], 'schematic_edit')
        self.assertEqual(len(received), 1)
        self.assertEqual(received[0]['seq'], 1)
        self.assertTrue(any(c['target'] == 'W1' and c['after'] == '20u' for c in ev['changes']))

        listing = bus.list_events(after=0)
        self.assertEqual(listing['latest_seq'], 1)
        self.assertEqual(len(listing['events']), 1)
        bus.close()

    def test_mcp_codesign_sync_tool_publishes_to_live_event_bus(self):
        class FakeApp:
            def __init__(self):
                self.live_events = WorkspaceEventBus()

        app = FakeApp()
        tools = {t['name']: t for t in mcp_connector.mcp_tool_definitions()}
        self.assertIn('ic_codesign_sync', tools)

        res = mcp_connector.dispatch_workbench_mcp_tool(
            app,
            'ic_codesign_sync',
            {
                'kind': 'waveform_focus',
                'title': 'AI 聚焦 AC 波特图核验相位裕度',
                'project_id': 'five-t-ota',
                'waveforms': {'view_id': 'ac_bode', 'compare_prev': True},
            },
            ui_base_url='http://127.0.0.1:8766',
        )
        self.assertEqual(res['seq'], 1)
        self.assertEqual(res['kind'], 'waveform_focus')
        self.assertEqual(app.live_events.list_events()['events'][0]['waveforms']['view_id'], 'ac_bode')


if __name__ == '__main__':
    unittest.main()
