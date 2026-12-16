import { vi } from 'vitest';

const calls: { method: string; args: unknown[] }[] = [];
vi.mock('@/backend/api', () => {
  const rec = (method: string) => (...args: unknown[]) => { calls.push({ method, args }); return Promise.resolve(null); };
  return {
    api: {
      saveOverlay: rec('saveOverlay'), saveOverlayAs: rec('saveOverlayAs'),
      renamePreset: rec('renamePreset'), deletePreset: rec('deletePreset'),
    },
  };
});

import type { AppConfig } from '@/backend/types';
import { useEditor } from './editor';

const config = {
  overlay: { theme: 'Dark', is_bike: false, ref_mode: 'none', ref_lap_csv_path: '', ref_lap_num: 0, gauges: [] },
  presets: { Karting: { theme: 'Light', gauges: [{ type: 'Dial', channel: 'speed', x: 0.1, y: 0.1, w: 0.2, h: 0.2 }] } },
  active_preset: '',
} as unknown as AppConfig;

const ed = () => useEditor.getState();

describe('overlay editor', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    calls.length = 0;
    useEditor.setState({ ready: false, undo: [], redo: [], selected: null, preset: '' });
    ed().init(config);
  });
  afterEach(() => vi.useRealTimers());

  it('adds a gauge with its type defaults, selects it, and saves once', () => {
    ed().addGauge('Info');
    ed().addGauge('Dial');
    const [info, dial] = ed().layout.gauges;
    expect(info.selected_fields).toEqual(['track', 'datetime', 'vehicle', 'weather', 'wind']);
    expect(info.channel).toBeUndefined();
    expect(dial.channel).toBe('speed');
    expect(dial.x).not.toBe(info.x);       // new gauges cascade
    expect(ed().selected).toBe(1);
    vi.advanceTimersByTime(300);
    expect(calls.filter(c => c.method === 'saveOverlay')).toHaveLength(1);
  });

  it('makes a drag one undo step, and redoes it', () => {
    ed().addGauge('Dial');
    for (let i = 1; i <= 5; i++) ed().changeGauge(0, g => { g.x = 0.1 * i; }, 'drag:0:1');
    expect(ed().layout.gauges[0].x).toBeCloseTo(0.5);
    ed().doUndo();
    expect(ed().layout.gauges[0].x).not.toBeCloseTo(0.5);
    expect(ed().layout.gauges).toHaveLength(1);
    ed().doUndo();
    expect(ed().layout.gauges).toHaveLength(0);
    ed().doRedo();
    ed().doRedo();
    expect(ed().layout.gauges[0].x).toBeCloseTo(0.5);
  });

  it('keeps the selection on the same gauge when one is removed or reordered', () => {
    ed().addGauge('Dial');
    ed().addGauge('Bar');
    ed().addGauge('Numeric');
    ed().select(2);
    ed().remove(0);
    expect(ed().selected).toBe(1);
    expect(ed().layout.gauges[1].type).toBe('Numeric');
    ed().reorder(1, 0);
    expect(ed().layout.gauges.map(g => g.type)).toEqual(['Numeric', 'Bar']);
    expect(ed().selected).toBe(0);
  });

  it('edits a named overlay in place', () => {
    ed().openPreset('Karting', config);
    expect(ed().preset).toBe('Karting');
    expect(ed().layout.theme).toBe('Light');
    ed().change(l => { l.theme = 'Dark'; });
    vi.advanceTimersByTime(300);
    const save = calls.filter(c => c.method === 'saveOverlayAs').at(-1);
    expect(save?.args[0]).toBe('Karting');
    expect((save?.args[1] as { theme: string }).theme).toBe('Dark');
    // Switching is undoable: back to the unnamed overlay's gauges.
    ed().doUndo();
    ed().doUndo();
    expect(ed().layout.gauges).toHaveLength(0);
    expect(ed().preset).toBe('');
    vi.advanceTimersByTime(300);
    expect(calls.at(-1)?.method).toBe('saveOverlay');   // the preset is left as it was
  });
});
