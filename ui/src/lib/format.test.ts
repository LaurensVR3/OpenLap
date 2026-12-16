import { baseName, fmtBytes, fmtClock, fmtDelta, fmtDuration, fmtLapTime } from './format';

describe('format', () => {
  it('lap times', () => {
    expect(fmtLapTime(61.2346)).toBe('1:01.235');
    expect(fmtLapTime(59.9)).toBe('59.900');
    expect(fmtLapTime(600)).toBe('10:00.000');
    expect(fmtLapTime(null)).toBe('—');
    expect(fmtLapTime(NaN)).toBe('—');
  });
  it('deltas are signed', () => {
    expect(fmtDelta(0.2314)).toBe('+0.231');
    expect(fmtDelta(-1.05)).toBe('-1.050');
    expect(fmtDelta(0)).toBe('±0.000');
  });
  it('clock, duration, bytes, names', () => {
    expect(fmtClock(72)).toBe('1:12');
    expect(fmtClock(3723)).toBe('1:02:03');
    expect(fmtDuration(42 * 60)).toBe('42 min');
    expect(fmtDuration(65 * 60)).toBe('1 h 05 min');
    expect(fmtBytes(120 * 1024 * 1024)).toBe('120 MB');
    expect(fmtBytes(1.5 * 1024 ** 3)).toBe('1.5 GB');
    expect(baseName('C:\\Videos\\clip.mp4')).toBe('clip.mp4');
    expect(baseName('/a/b.csv')).toBe('b.csv');
  });
});
