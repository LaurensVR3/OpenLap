import type { LibrarySession } from '@/backend/types';
import { findDuplicates, groupByDay, groupByTrack, matchesQuery, sameTrack } from './grouping';
import { outlapDuration, parseVideoTime, fmtVideoTime } from './VideoSyncPanel';
import { fmtClockOffset } from './CameraLinkButton';

function s(p: Partial<LibrarySession> & { csv_path: string }): LibrarySession {
  return {
    source: 'RaceBox', csv_start: '2026-11-22T10:00:00', matched: true, needs_conversion: false, xrk_path: null,
    video_paths: ['v.mp4'], video_override: false, sync_offset: null, sync_source: null, auto_sync_failed: false,
    track: 'Genk', track_raw: 'Genk', lap_count: 10, best: 60, speed_unit: 'kmh', is_bike: false,
    secondary: null, second_camera: null, has_notes: false, other_videos: [],
    ...p,
  };
}

describe('library grouping', () => {
  it('groups by local day, newest first, and marks the day best only when there is a choice', () => {
    const lib = [
      s({ csv_path: 'a', csv_start: '2026-11-22T09:00:00', best: 61 }),
      s({ csv_path: 'b', csv_start: '2026-11-22T11:00:00', best: 59.5 }),
      s({ csv_path: 'c', csv_start: '2026-10-01T11:00:00', best: 58 }),
    ];
    const days = groupByDay(lib);
    expect(days.map(d => d.day)).toEqual(['2026-11-22', '2026-10-01']);
    expect(days[0].sessions.map(x => x.csv_path)).toEqual(['b', 'a']);
    expect(days[0].bestCsv).toBe('b');
    expect(days[1].bestCsv).toBeNull();
  });

  it('treats a second copy of a file as a duplicate of the synced one', () => {
    const lib = [
      s({ csv_path: 'copy.csv', sync_offset: 1, sync_source: 'auto' }),
      s({ csv_path: 'orig.csv', sync_offset: 2, sync_source: 'user' }),
      s({ csv_path: 'other.csv', csv_start: '2026-11-22T12:00:00' }),
    ];
    const d = findDuplicates(lib);
    expect([...d.entries()]).toEqual([['copy.csv', 'orig.csv']]);
    const days = groupByDay(lib, d);
    expect(days[0].bestCsv).not.toBe('copy.csv');
    expect(groupByTrack(lib, d)[0].sessions).toHaveLength(2);
  });

  it('groups tracks case-insensitively with their best lap', () => {
    const lib = [s({ csv_path: 'a', track: 'Genk', best: 61 }), s({ csv_path: 'b', track: 'genk', best: 58 }), s({ csv_path: 'c', track: '' })];
    const g = groupByTrack(lib);
    expect(g[0].sessions).toHaveLength(2);
    expect(g[0].best).toBe(58);
    expect(g[g.length - 1].key).toBe('');
    expect(sameTrack(lib, 'GENK', 'a').map(x => x.csv_path)).toEqual(['b']);
  });

  it('searches every word in track, source and date', () => {
    const x = s({ csv_path: 'C:/data/abc.csv' });
    expect(matchesQuery(x, 'genk 2026-11')).toBe(true);
    expect(matchesQuery(x, 'genk zolder')).toBe(false);
    expect(matchesQuery(x, 'racebox')).toBe(true);
  });
});

describe('video sync helpers', () => {
  it('reads and writes video positions', () => {
    expect(parseVideoTime('83.5')).toBe(83.5);
    expect(parseVideoTime('1:23,5')).toBe(83.5);
    expect(parseVideoTime('-0:05')).toBe(-5);
    expect(parseVideoTime('1:2:3')).toBe(3723);
    expect(parseVideoTime('abc')).toBeNull();
    expect(fmtVideoTime(83.5)).toBe('1:23.500');
    expect(fmtVideoTime(-5)).toBe('-0:05.000');
  });

  it('takes lap 1 as the first lap that is not an outlap', () => {
    const lap = (i: number, start: number, out = false) =>
      ({ lap_idx: i, lap_num: i, duration: 60, is_best: false, elapsed_start: start, is_outlap: out, is_inlap: false });
    expect(outlapDuration([lap(0, 0, true), lap(1, 42.5)])).toBe(42.5);
    expect(outlapDuration([lap(0, 0)])).toBe(0);
  });

  it('writes camera clock errors in days, hours and minutes', () => {
    expect(fmtClockOffset(90061)).toBe('+1d 1h 1m');
    expect(fmtClockOffset(-3720)).toBe('−1h 2m');
    expect(fmtClockOffset(59)).toBe('+0m');
  });
});
