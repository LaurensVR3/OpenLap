/**
 * clip_timeline.js — one <video> element playing a recording's clips end to
 * end, on one timeline.
 *
 * Cameras split a recording into chapters (DJI: about 409 s each). Sync
 * offsets and lap times count from the first clip's start, as the export
 * reads them (get_video_timeline), so a player that showed only the first
 * clip put any later lap on the wrong footage. ClipTimeline maps a timeline
 * time T to (clip, time in clip), swaps the element's source when T is in
 * another clip, and moves on to the next clip when one ends.
 *
 *   const tl = new ClipTimeline(videoEl, path => urlFor(path));
 *   tl.setClips(timeline.clips);   // [{path, start, duration}], from getVideoTimeline
 *   tl.seek(T);  tl.time;  tl.duration;
 *
 * Until setClips is called (or with no clips) it is the element itself:
 * time and duration are the element's own.
 */
class ClipTimeline {
  constructor(video, urlFor) {
    this.video = video;
    this.urlFor = urlFor;
    this.clips = [];
    this.idx = 0;
    this._pending = null;      // a time to seek to once the clip's metadata is in
    this._playOnLoad = false;
    this.onchange = null;      // called when a clip switch has landed
    video.addEventListener('loadedmetadata', () => {
      if (this._pending != null) {
        const T = this._pending;
        this._pending = null;
        video.currentTime = Math.max(0, T - this.start);
      }
      if (this._playOnLoad) {
        this._playOnLoad = false;
        video.play()?.catch?.(() => {});
      }
      this.onchange?.();
    });
    video.addEventListener('ended', () => {
      if (this.idx + 1 < this.clips.length) this.seek(this.clips[this.idx + 1].start, true);
    });
  }

  /** The recording's clips; the element is assumed to show clip 0. */
  setClips(clips) {
    this.clips = (clips || []).filter(c => c && c.duration > 0);
    this.idx = 0;
  }

  /** Timeline time the current clip starts at. */
  get start() { return this.clips[this.idx]?.start || 0; }

  get duration() {
    const c = this.clips[this.clips.length - 1];
    return c ? c.start + c.duration : (this.video.duration || 0);
  }

  /** Current timeline time (the target while a clip switch loads). */
  get time() {
    return this._pending ?? (this.start + (this.video.currentTime || 0));
  }

  /** Whether there is something to seek in yet. */
  get ready() { return this.clips.length > 0 || this.video.readyState >= 1; }

  /** Show timeline time T, switching clips if needed; *play* starts playback. */
  seek(T, play = false) {
    const end = this.duration;
    T = Math.max(0, end > 0 ? Math.min(T, end - 0.001) : T);
    if (!this.clips.length) {
      this.video.currentTime = T;
      if (play) this.video.play()?.catch?.(() => {});
      return;
    }
    let ci = 0;
    while (ci + 1 < this.clips.length && this.clips[ci + 1].start <= T) ci++;
    if (ci !== this.idx) {
      this._playOnLoad = play || !this.video.paused;
      this.idx = ci;
      this._pending = T;
      this.video.src = this.urlFor(this.clips[ci].path);
      return;
    }
    if (this.video.readyState >= 1) {
      this._pending = null;
      this.video.currentTime = T - this.start;
    } else {
      this._pending = T;
    }
    if (play) this.video.play()?.catch?.(() => {});
  }
}

if (typeof module !== 'undefined') module.exports = { ClipTimeline };
