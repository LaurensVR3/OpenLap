import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import {
  AlertTriangle, ChevronFirst, ChevronLast, ChevronLeft, ChevronRight, Flag, FolderOpen, Info,
  Locate, Pause, Play, RotateCcw, Sparkles, Unlink, VideoOff, XCircle,
} from 'lucide-react';
import { api } from '@/backend/api';
import { keys, patchLibrarySession, queryClient, useLaps, useMediaUrl, useVideoTimeline } from '@/backend/queries';
import type { LapInfo, LibrarySession } from '@/backend/types';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Kbd } from '@/components/ui/kbd';
import { Slider } from '@/components/ui/slider';
import { ClipTimeline } from '@/engine/clip_timeline';
import { useActivity } from '@/stores/activity';
import { fmtDelta } from '@/lib/format';
import { cn } from '@/lib/utils';

export const VIDEO_FILTER = 'Video Files (*.mp4;*.mov;*.m4v;*.avi;*.mkv;*.mts;*.m2ts;*.webm)';

/** "1:23.456" — a position in a recording. */
export function fmtVideoTime(t: number): string {
  if (!Number.isFinite(t)) return '—';
  const neg = t < 0;
  const s = Math.abs(t);
  const m = Math.floor(s / 60);
  return `${neg ? '-' : ''}${m}:${(s - m * 60).toFixed(3).padStart(6, '0')}`;
}

/** Seconds from "83.4", "1:23.456" or "-0:05"; null if unreadable. */
export function parseVideoTime(text: string): number | null {
  const v = text.trim().replace(',', '.');
  if (!v) return null;
  const neg = v.startsWith('-');
  const body = neg ? v.slice(1) : v;
  const parts = body.split(':');
  if (parts.length > 3 || parts.some(p => p === '' || Number.isNaN(Number(p)))) return null;
  const secs = parts.reduce((acc, p) => acc * 60 + Number(p), 0);
  return neg ? -secs : secs;
}

/** Time from the session's start to the start of lap 1 (the outlap's length). */
export function outlapDuration(laps: LapInfo[]): number {
  return laps.find(l => !l.is_outlap)?.elapsed_start || 0;
}

/**
 * Align a session's video with its telemetry: find the frame where lap 1
 * starts and mark it. The offset saved is the video time at the session's
 * start, which is how every player and the export read it.
 */
export function VideoSyncPanel({ s }: { s: LibrarySession }) {
  const { t } = useTranslation();
  const csv = s.csv_path;
  const videoRef = useRef<HTMLVideoElement>(null);
  const tlRef = useRef<ClipTimeline | null>(null);
  const mediaUrl = useMediaUrl();
  const timeline = useVideoTimeline(s.video_paths);
  const laps = useLaps(csv);
  const autoSync = useActivity(a => a.items.autoSync);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [error, setError] = useState(false);
  const [typed, setTyped] = useState<string | null>(null);
  const sought = useRef(false);

  const fps = timeline.data?.clips[0]?.fps || 30;
  const lapsKnown = (laps.data?.length ?? 0) > 0;
  const outlap = lapsKnown ? outlapDuration(laps.data!) : 0;
  const savedLap1 = s.sync_offset != null && lapsKnown ? s.sync_offset + outlap : null;
  const syncingThis = autoSync.running && autoSync.csv === csv;

  // One ClipTimeline per element and recording.
  useEffect(() => {
    const v = videoRef.current;
    if (!v || !s.video_paths.length || !mediaUrl(s.video_paths[0])) return;
    const tl = new ClipTimeline(v, mediaUrl);
    tlRef.current = tl;
    sought.current = false;
    setError(false);
    v.src = mediaUrl(s.video_paths[0]);
    const onTime = () => {
      if (!v.seeking) setTime(tl.time);
    };
    const onMeta = () => setDuration(tl.duration);
    const onErr = () => setError(true);
    const onPlay = () => setPlaying(true);
    const onPause = () => setPlaying(false);
    tl.onchange = () => {
      setTime(tl.time);
      setDuration(tl.duration);
    };
    v.addEventListener('timeupdate', onTime);
    v.addEventListener('seeked', onTime);
    v.addEventListener('loadedmetadata', onMeta);
    v.addEventListener('error', onErr);
    v.addEventListener('play', onPlay);
    v.addEventListener('pause', onPause);
    return () => {
      v.pause();
      v.removeEventListener('timeupdate', onTime);
      v.removeEventListener('seeked', onTime);
      v.removeEventListener('loadedmetadata', onMeta);
      v.removeEventListener('error', onErr);
      v.removeEventListener('play', onPlay);
      v.removeEventListener('pause', onPause);
      v.removeAttribute('src');
      v.load();
      tlRef.current = null;
    };
    // mediaUrl changes identity each render; the port is what matters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [csv, s.video_paths.join('|'), !!mediaUrl('x')]);

  useEffect(() => {
    const tl = tlRef.current;
    if (tl && timeline.data?.clips.length) {
      tl.setClips(timeline.data.clips);
      setDuration(tl.duration);
    }
  }, [timeline.data]);

  // Smooth clock while playing (timeupdate fires ~4×/s).
  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    const tick = () => {
      const tl = tlRef.current;
      if (tl) setTime(tl.time);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing]);

  const seek = useCallback((T: number) => {
    const tl = tlRef.current;
    if (!tl) return;
    sought.current = true;
    const end = tl.duration || duration;
    const clamped = Math.max(0, end ? Math.min(T, end) : T);
    tl.seek(clamped);
    setTime(clamped);
  }, [duration]);

  // Open at the saved lap-1 start once the recording and laps are known.
  useEffect(() => {
    if (sought.current || savedLap1 == null || !duration || !timeline.data) return;
    sought.current = true;
    tlRef.current?.seek(Math.max(0, Math.min(duration, savedLap1)));
    setTime(Math.max(0, Math.min(duration, savedLap1)));
  }, [savedLap1, duration, timeline.data]);

  const step = (frames: number) => seek((tlRef.current?.time ?? time) + frames / fps);
  const jump = (secs: number) => seek((tlRef.current?.time ?? time) + secs);
  const togglePlay = () => {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) v.play().catch(() => {});
    else v.pause();
  };

  const mark = async () => {
    const tl = tlRef.current;
    if (!tl) return;
    let lapList = laps.data;
    if (!lapList?.length) lapList = await queryClient.fetchQuery({ queryKey: keys.laps(csv), queryFn: () => api.getLaps(csv) });
    if (!lapList?.length) {
      toast.error(t('sync.lapsUnavailable'));
      return;
    }
    const offset = tl.time - outlapDuration(lapList);
    await api.setSyncOffset(csv, offset);
    patchLibrarySession(csv, { sync_offset: offset, sync_source: 'user', sync_review: false, auto_sync_failed: false });
    queryClient.invalidateQueries({ queryKey: keys.config });
    toast.success(t('sync.saved', { offset: fmtDelta(offset) }));
  };

  const unset = async () => {
    await api.clearOffset(csv);
    patchLibrarySession(csv, { sync_offset: null, sync_source: null, sync_review: false, auto_sync_failed: false });
    queryClient.invalidateQueries({ queryKey: keys.config });
  };

  const retry = async () => {
    const r = await api.retryAutoSync(csv);
    patchLibrarySession(csv, { auto_sync_failed: false });
    if (!r.queued) toast.info(t('sync.retryBusy'));
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if ((e.target as HTMLElement).tagName === 'INPUT') return;
    const big = e.shiftKey;
    if (e.key === 'ArrowLeft') big ? jump(-1) : step(-1);
    else if (e.key === 'ArrowRight') big ? jump(1) : step(1);
    else if (e.key === ' ') togglePlay();
    else if (e.key.toLowerCase() === 'm') mark();
    else return;
    e.preventDefault();
  };

  const banner = useMemo(() => {
    if (syncingThis) return { tone: 'info', icon: Sparkles, text: t('sync.bannerSyncing') } as const;
    if (s.sync_review && s.sync_offset != null) return { tone: 'warning', icon: AlertTriangle, text: t('sync.bannerReview') } as const;
    if (s.sync_source === 'auto' && s.sync_offset != null) return { tone: 'info', icon: Sparkles, text: t('sync.bannerAuto') } as const;
    if (s.auto_sync_failed && s.sync_offset == null) return { tone: 'danger', icon: XCircle, text: t('sync.bannerFailed') } as const;
    if (s.sync_offset == null) return { tone: 'muted', icon: Info, text: t('sync.bannerUnset') } as const;
    return null;
  }, [syncingThis, s.sync_review, s.sync_offset, s.sync_source, s.auto_sync_failed, t]);

  const markerPct = savedLap1 != null && duration ? (savedLap1 / duration) * 100 : null;

  return (
    <div className="flex flex-col gap-3" tabIndex={-1} onKeyDown={onKeyDown}>
      {banner && (
        <div
          className={cn(
            'flex items-start gap-2 rounded-md px-3 py-2 text-xs',
            banner.tone === 'info' && 'bg-info-soft text-info',
            banner.tone === 'warning' && 'bg-warning-soft text-warning',
            banner.tone === 'danger' && 'bg-danger-soft text-destructive',
            banner.tone === 'muted' && 'bg-muted text-muted-foreground',
          )}
        >
          <banner.icon className={cn('mt-px size-3.5 shrink-0', syncingThis && 'animate-pulse')} />
          <span>{banner.text}</span>
        </div>
      )}

      <div className="relative aspect-video overflow-hidden rounded-lg bg-black">
        <video ref={videoRef} className="size-full object-contain" preload="metadata" muted playsInline onClick={togglePlay} />
        {error && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 p-6 text-center text-xs text-white/80">
            <VideoOff className="size-6" />
            {t('sync.cannotPreview')}
          </div>
        )}
        {s.video_paths.length > 1 && (
          <span className="absolute top-2 right-2 rounded bg-black/60 px-1.5 py-0.5 text-2xs text-white/90">
            {t('sync.clips', { count: s.video_paths.length })}
          </span>
        )}
      </div>

      <div className="relative">
        <Slider
          value={[time]}
          min={0}
          max={Math.max(duration, 0.001)}
          step={1 / fps}
          onValueChange={([v]) => seek(v)}
          aria-label={t('sync.position')}
        />
        {markerPct != null && (
          <span
            className="pointer-events-none absolute -top-1 h-4 w-0.5 rounded bg-success"
            style={{ left: `${markerPct}%` }}
            title={t('sync.savedMarker')}
          />
        )}
      </div>

      <div className="flex items-center gap-1">
        <Button variant="outline" size="icon-sm" onClick={() => jump(-1)} title={t('sync.back1s')}><ChevronFirst /></Button>
        <Button variant="outline" size="icon-sm" onClick={() => step(-1)} title={t('sync.back1f')}><ChevronLeft /></Button>
        <Button variant="outline" size="icon-sm" onClick={togglePlay} title={playing ? t('player.pause') : t('player.play')}>
          {playing ? <Pause /> : <Play />}
        </Button>
        <Button variant="outline" size="icon-sm" onClick={() => step(1)} title={t('sync.fwd1f')}><ChevronRight /></Button>
        <Button variant="outline" size="icon-sm" onClick={() => jump(1)} title={t('sync.fwd1s')}><ChevronLast /></Button>
        <Input
          className="ml-2 h-8 w-28 text-center font-mono text-xs tabular"
          value={typed ?? fmtVideoTime(time)}
          onFocus={e => { setTyped(fmtVideoTime(time)); e.target.select(); }}
          onChange={e => setTyped(e.target.value)}
          onBlur={() => setTyped(null)}
          onKeyDown={e => {
            if (e.key === 'Enter') {
              const v = parseVideoTime(typed ?? '');
              if (v != null) seek(v);
              setTyped(null);
              (e.target as HTMLInputElement).blur();
            } else if (e.key === 'Escape') {
              setTyped(null);
              (e.target as HTMLInputElement).blur();
            }
          }}
          aria-label={t('sync.position')}
        />
        <span className="text-xs text-muted-foreground tabular">/ {fmtVideoTime(duration)}</span>
      </div>

      <div className="flex flex-wrap items-center gap-2 rounded-lg border bg-muted/40 p-2.5">
        <Button size="sm" onClick={mark} disabled={!duration || error}>
          <Flag /> {s.sync_source === 'auto' || s.sync_review ? t('sync.confirm') : t('sync.mark')}
          <Kbd className="ml-1 bg-primary-foreground/10 text-primary-foreground">M</Kbd>
        </Button>
        <div className="min-w-0 flex-1 text-xs leading-snug">
          {savedLap1 != null ? (
            <>
              <div className="font-medium">
                {savedLap1 >= 0
                  ? t('sync.lap1At', { time: fmtVideoTime(savedLap1) })
                  : t('sync.lap1Before', { time: fmtVideoTime(-savedLap1) })}
              </div>
              <div className="text-muted-foreground tabular">{t('sync.offsetIs', { offset: fmtDelta(s.sync_offset) })}</div>
            </>
          ) : s.sync_offset != null ? (
            <div className="text-muted-foreground tabular">{t('sync.offsetIs', { offset: fmtDelta(s.sync_offset) })}</div>
          ) : (
            <div className="text-muted-foreground">{t('sync.howTo')}</div>
          )}
        </div>
        {savedLap1 != null && savedLap1 >= 0 && (
          <Button variant="ghost" size="sm" onClick={() => seek(savedLap1)} title={t('sync.gotoSaved')}>
            <Locate /> {t('sync.gotoSavedShort')}
          </Button>
        )}
      </div>

      <div className="flex flex-wrap gap-2">
        {s.sync_offset != null && s.sync_source !== 'camera' && (
          <Button variant="outline" size="sm" onClick={unset}><RotateCcw /> {t('sync.clear')}</Button>
        )}
        {s.sync_offset == null && !syncingThis && (
          <Button variant="outline" size="sm" onClick={retry}><Sparkles /> {t('sync.retry')}</Button>
        )}
        <ChangeVideoButton s={s} />
        {s.video_override && <UnlinkVideoButton csv={csv} />}
      </div>
      <p className="text-2xs text-muted-foreground">{t('sync.keys')}</p>
    </div>
  );
}

export function ChangeVideoButton({ s, label }: { s: LibrarySession; label?: string }) {
  const { t } = useTranslation();
  const pick = async () => {
    const path = await api.openFileDialog([VIDEO_FILTER], s.video_paths[0] || '').catch(() => null);
    if (!path) return;
    const r = await api.linkVideo(s.csv_path, path);
    await queryClient.invalidateQueries({ queryKey: keys.library });
    toast.success(r.auto_sync ? t('sync.linkedSyncing') : t('sync.linked'));
  };
  return (
    <Button variant="outline" size="sm" onClick={pick}>
      <FolderOpen /> {label || t('sync.changeVideo')}
    </Button>
  );
}

function UnlinkVideoButton({ csv }: { csv: string }) {
  const { t } = useTranslation();
  return (
    <Button
      variant="ghost"
      size="sm"
      onClick={async () => {
        await api.unlinkVideo(csv);
        await queryClient.invalidateQueries({ queryKey: keys.library });
        toast.success(t('sync.unlinked'));
      }}
    >
      <Unlink /> {t('sync.unlink')}
    </Button>
  );
}
