export interface TimelineClip {
  path: string;
  start: number;
  duration: number;
}

/** One <video> element playing a recording's clips end to end (clip_timeline.js). */
export class ClipTimeline {
  constructor(video: HTMLVideoElement, urlFor: (path: string) => string);
  video: HTMLVideoElement;
  clips: TimelineClip[];
  idx: number;
  onchange: (() => void) | null;
  setClips(clips: TimelineClip[]): void;
  readonly start: number;
  readonly duration: number;
  readonly time: number;
  readonly ready: boolean;
  seek(T: number, play?: boolean): void;
}
