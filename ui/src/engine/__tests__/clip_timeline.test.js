/**
 * ClipTimeline: one <video> element playing a recording's clips end to end
 * (the Data tab's alignment video).
 */
import { describe, test, expect, vi, beforeEach } from 'vitest';
import { ClipTimeline as ClipTimelineClass } from '../clip_timeline.js';

const CLIPS = [
  { path: 'a.mp4', start: 0,   duration: 100 },
  { path: 'b.mp4', start: 100, duration: 50 },
];

function makeVideo() {
  const v = document.createElement('video');
  let ready = 1;
  Object.defineProperty(v, 'readyState', { configurable: true, get: () => ready });
  v.setReady = r => { ready = r; };
  v.play = vi.fn(() => Promise.resolve());
  return v;
}

describe('ClipTimeline', () => {
  let ClipTimeline, v, tl;
  beforeEach(() => {
    ClipTimeline = ClipTimelineClass;
    v = makeVideo();
    tl = new ClipTimeline(v, p => `http://x/?f=${p}`);
  });

  test('without clips it is the element itself', () => {
    tl.seek(12.5);
    expect(v.currentTime).toBe(12.5);
    expect(tl.time).toBe(12.5);
  });

  test('a time in a later clip loads that clip and lands there once it is ready', () => {
    tl.setClips(CLIPS);
    expect(tl.duration).toBe(150);
    tl.seek(120);
    expect(v.src).toBe('http://x/?f=b.mp4');
    expect(tl.time).toBe(120);                   // the target, while loading
    v.dispatchEvent(new Event('loadedmetadata'));
    expect(v.currentTime).toBe(20);
    expect(tl.time).toBe(120);
    tl.seek(5);                                  // and back to the first clip
    expect(v.src).toBe('http://x/?f=a.mp4');
    v.dispatchEvent(new Event('loadedmetadata'));
    expect(v.currentTime).toBe(5);
  });

  test('the end of a clip moves on to the next, still playing', () => {
    tl.setClips(CLIPS);
    v.dispatchEvent(new Event('ended'));
    expect(v.src).toBe('http://x/?f=b.mp4');
    v.dispatchEvent(new Event('loadedmetadata'));
    expect(v.currentTime).toBe(0);
    expect(v.play).toHaveBeenCalled();
    v.dispatchEvent(new Event('ended'));         // the last clip: stays
    expect(v.src).toBe('http://x/?f=b.mp4');
  });

  test('seeks are kept inside the recording', () => {
    tl.setClips(CLIPS);
    tl.seek(-3);
    expect(v.currentTime).toBe(0);
    tl.seek(999);
    v.dispatchEvent(new Event('loadedmetadata'));
    expect(tl.time).toBeCloseTo(149.999, 3);
  });
});
