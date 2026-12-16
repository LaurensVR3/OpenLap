"""The editor preview and the Telemetry player (ui/src/engine: what each
gauge shows in live_data.js, the type list in gauge_types.ts) and the
export (gauge_channels.py) must
show the same thing. They are separate code, and
the preview's copy had drifted: a different history span, different ranges
for altitude and lap time, and no delta channel at all. These tests read the
JS source and fail when a value stops matching its Python counterpart."""
import re
from pathlib import Path

import pytest

from gauge_channels import GAUGE_CHANNELS, HISTORY_POINTS, HISTORY_WINDOW_S

_ROOT = Path(__file__).resolve().parent.parent
_JS = _ROOT / 'ui' / 'src' / 'engine'
GAUGE_TYPES_TS = (_JS / 'gauge_types.ts').read_text(encoding='utf-8')
# The channel table and history window the preview (and the Telemetry
# page's player) build gauge data with.
LIVE_DATA_JS = (_JS / 'live_data.js').read_text(encoding='utf-8')
# The old UI (until 2.0 replaces it) keeps its own copies of the engine.
_LEGACY = _ROOT / 'frontend' / 'js'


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


def test_every_gauge_type_is_offered_in_the_editor_and_has_a_renderer():
    """The editor, the player and the export all draw from one renderer
    table, so a type is either drawn everywhere or nowhere. Video gauges are
    the recording itself (FFmpeg overlays it), not drawn."""
    from gauge_channels import GAUGE_TYPES
    types_js = GAUGE_TYPES_TS[GAUGE_TYPES_TS.index('GAUGE_TYPES: GaugeTypeInfo[] = ['):]
    types_js = types_js[:types_js.index('];')]
    js_types = set(re.findall(r"\{ value: '([^']+)',\s+label:", types_js))
    registry = (_JS / 'gauges' / 'registry.js').read_text(encoding='utf-8')
    renderers = registry[registry.index('export const GaugeRenderers = {'):]
    renderers += (_JS / 'gauges' / 'with_image.js').read_text(encoding='utf-8')
    assert js_types == set(GAUGE_TYPES), 'editor type list and gauge_channels.GAUGE_TYPES differ'
    for name in GAUGE_TYPES:
        if name != 'Video':
            assert f"'{name}'" in renderers, f'{name}: no renderer in gauges/registry.js'


def test_the_export_page_loads_every_gauge_renderer():
    """A new gauges/*.js must reach the export page too, or the export would
    leave that gauge out: the export worker draws with registry.js, which
    must import every renderer. image.js needs the DOM a Web Worker lacks;
    Image gauges are drawn in Python (overlay_worker._image_gauge)."""
    registry = (_JS / 'gauges' / 'registry.js').read_text(encoding='utf-8')
    imported = set(re.findall(r"from '\./(\w+)\.js'", registry))
    gauges = {p.stem for p in (_JS / 'gauges').glob('*.js')} - {'image', 'base', 'registry', 'with_image'}
    assert imported == gauges
    worker = (_JS / 'export' / 'worker.js').read_text(encoding='utf-8')
    assert "from '../gauges/registry.js'" in worker


def _strip_module_syntax(text):
    text = re.sub(r"^import .*;\n", '', text, flags=re.M)
    return re.sub(r'^export (const|class|function) ', r'\1 ', text, flags=re.M).lstrip('\n')


@pytest.mark.parametrize('name', sorted(
    p.relative_to(_JS).as_posix() for p in (_JS / 'gauges').glob('*.js')
    if p.stem not in ('registry', 'with_image')) + ['live_data.js'])
def test_the_old_ui_draws_with_the_same_code(name):
    """Until 2.0 replaces the old UI, its gauges and live data are copies of
    the engine's (classic scripts there, ES modules here): a change must be
    made in both, or the old editor would preview one thing and export
    another."""
    def body(t):
        return re.sub(r'^/\*\*.*?\*/\n', '', t, count=1, flags=re.S).strip()
    engine = body(_strip_module_syntax((_JS / name).read_text(encoding='utf-8')))
    legacy = body((_LEGACY / name).read_text(encoding='utf-8'))
    assert engine == legacy, f'{name} differs between ui/src/engine and frontend/js'
