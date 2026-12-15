"""The editor preview (frontend/js/pages/editor.js, with what each gauge
shows in frontend/js/live_data.js) and the export (gauge_channels.py) must
show the same thing. They are separate code, and
the preview's copy had drifted: a different history span, different ranges
for altitude and lap time, and no delta channel at all. These tests read the
JS source and fail when a value stops matching its Python counterpart."""
import re
from pathlib import Path

import pytest

from gauge_channels import GAUGE_CHANNELS, HISTORY_POINTS, HISTORY_WINDOW_S

_JS = Path(__file__).resolve().parent.parent / 'frontend' / 'js'
EDITOR_JS = (_JS / 'pages' / 'editor.js').read_text(encoding='utf-8')
# The channel table and history window the preview (and the Analysis
# page's player) build gauge data with.
LIVE_DATA_JS = (_JS / 'live_data.js').read_text(encoding='utf-8')


def _js_const(name):
    m = re.search(rf'const {name}\s*=\s*([0-9.]+)', LIVE_DATA_JS)
    assert m, f'{name} not found in live_data.js'
    return float(m.group(1))


def test_history_window_matches():
    assert _js_const('HISTORY_WINDOW_S') == HISTORY_WINDOW_S
    assert _js_const('HISTORY_POINTS') == HISTORY_POINTS


def _live_fields():
    body = LIVE_DATA_JS[LIVE_DATA_JS.index('function fields('):]
    body = body[:body.index('\n  }\n')]
    out = {}
    for line in body.splitlines():
        m = re.search(r"(\w+):\s*\{\s*key:'(\w+)',\s*label:'([^']*)'", line)
        if not m:
            continue
        bounds = re.search(r"min:(-?[0-9.]+),\s*max:(-?[0-9.]+)", line)
        out[m.group(1)] = {'key': m.group(2), 'label': m.group(3),
                           'min': bounds.group(1) if bounds else None,
                           'max': bounds.group(2) if bounds else None}
    return out


@pytest.mark.parametrize('channel', [c for c in GAUGE_CHANNELS if c not in ('g_meter',)])
def test_every_export_channel_has_the_same_preview_definition(channel):
    fields = _live_fields()
    assert channel in fields, f'{channel} missing from live_data.js fields()'
    js, py = fields[channel], GAUGE_CHANNELS[channel]
    assert js['key'] == py['hist_key']
    assert js['label'] == py['label']
    if channel != 'speed':   # speed's bounds are unit-converted expressions in JS
        assert float(js['min']) == py['min'] and float(js['max']) == py['max']


def test_every_style_plugin_is_offered_in_the_editor_with_a_preview_renderer():
    """map_progress.py once existed only on the export side: no editor entry,
    no JS renderer, and the worker did not route it — an orphan."""
    from style_registry import available_styles
    from gauge_channels import GAUGE_TYPES
    js_types = set(re.findall(r"\{ value: '([^']+)',\s+label:", EDITOR_JS))
    # One renderer table for the editor, the player and the Canvas export.
    registry = (_JS / 'gauges' / 'registry.js').read_text(encoding='utf-8')
    renderers = registry[registry.index('globalThis.GaugeRenderers = {'):]
    for name in available_styles('gauge') + available_styles('map'):
        assert name in GAUGE_TYPES, f'{name}: missing from gauge_channels.GAUGE_TYPES'
        assert name in js_types, f'{name}: missing from the editor type list'
        assert f"'{name}'" in renderers, f'{name}: no renderer in gauges/registry.js'
