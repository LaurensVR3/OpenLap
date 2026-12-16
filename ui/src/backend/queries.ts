/**
 * Server state for the UI: TanStack Query keys and hooks over api.ts. The
 * backend's push events invalidate what they change (useBackendInvalidation,
 * mounted once in the app shell).
 */
import { QueryClient, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from './api';
import { useBackendEvent } from './events';
import type { Library, LibrarySession } from './types';

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // The backend is local: data is fresh until an event says otherwise.
      staleTime: Infinity,
      retry: 1,
      refetchOnWindowFocus: false,
    },
  },
});

export const keys = {
  config: ['config'] as const,
  library: ['library'] as const,
  summary: (csv: string) => ['summary', csv] as const,
  meta: (csv: string) => ['meta', csv] as const,
  laps: (csv: string) => ['laps', csv] as const,
  analysis: (csv: string) => ['analysis', csv] as const,
  trackLines: (csv: string) => ['trackLines', csv] as const,
  channels: (csv: string) => ['channels', csv] as const,
  fileChannels: (path: string) => ['fileChannels', path] as const,
  timeline: (paths: string[]) => ['timeline', ...paths] as const,
  videoPort: ['videoPort'] as const,
  about: ['about'] as const,
  update: ['update'] as const,
  encoders: ['encoders'] as const,
  presets: ['presets'] as const,
  overlay: ['overlay'] as const,
  aimDll: ['aimDll'] as const,
};

/** Everything that depends on how a session's laps are cut or merged. */
export function invalidateSession(csv: string) {
  for (const k of [keys.summary(csv), keys.laps(csv), keys.analysis(csv), keys.trackLines(csv),
    keys.channels(csv), keys.meta(csv)]) {
    queryClient.invalidateQueries({ queryKey: k });
  }
}

export function useConfig() {
  return useQuery({ queryKey: keys.config, queryFn: api.getConfig });
}

export function useLibrary() {
  return useQuery({ queryKey: keys.library, queryFn: api.getLibrary });
}

/** One session of the library, by path (undefined while loading or unknown). */
export function useLibrarySession(csv: string | null | undefined): LibrarySession | undefined {
  const lib = useLibrary();
  return csv ? lib.data?.sessions.find(s => s.csv_path === csv) : undefined;
}

/** Change one session in the cached library without refetching it. */
export function patchLibrarySession(csv: string, patch: Partial<LibrarySession>) {
  queryClient.setQueryData<Library>(keys.library, lib =>
    lib && {
      ...lib,
      sessions: lib.sessions.map(s => (s.csv_path === csv ? { ...s, ...patch } : s)),
    },
  );
}

export function useSessionSummary(csv: string | null | undefined) {
  return useQuery({
    queryKey: keys.summary(csv || ''),
    queryFn: () => api.getSessionSummary(csv!),
    enabled: !!csv,
  });
}

export function useAbout() {
  return useQuery({ queryKey: keys.about, queryFn: api.getAboutInfo });
}

export function useUpdateInfo(enabled: boolean) {
  return useQuery({ queryKey: keys.update, queryFn: api.checkForUpdate, enabled, retry: 0 });
}

export function useSessionMeta(csv: string | null | undefined) {
  return useQuery({
    queryKey: keys.meta(csv || ''),
    queryFn: () => api.getSessionMeta(csv!),
    enabled: !!csv,
  });
}

export function useLaps(csv: string | null | undefined) {
  return useQuery({ queryKey: keys.laps(csv || ''), queryFn: () => api.getLaps(csv!), enabled: !!csv });
}

export function useTrackLines(csv: string | null | undefined) {
  return useQuery({
    queryKey: keys.trackLines(csv || ''),
    queryFn: () => api.getTrackLines(csv!),
    enabled: !!csv,
  });
}

/** One file's own channels (no secondary merge). */
export function useFileChannels(path: string | null | undefined) {
  return useQuery({
    queryKey: keys.fileChannels(path || ''),
    queryFn: () => api.listSessionChannels(path!),
    enabled: !!path,
  });
}

/** A session's channels as gauges see them (secondary file merged in). */
export function useChannels(csv: string | null | undefined) {
  return useQuery({
    queryKey: keys.channels(csv || ''),
    queryFn: () => api.getAvailableChannels(csv!),
    enabled: !!csv,
  });
}

export function useVideoTimeline(paths: string[] | null | undefined) {
  const p = paths || [];
  return useQuery({
    queryKey: keys.timeline(p),
    queryFn: () => api.getVideoTimeline(p),
    enabled: p.length > 0,
  });
}

export function useVideoPort() {
  return useQuery({ queryKey: keys.videoPort, queryFn: api.getVideoServerPort });
}

/** URL of a local video or image, served by the backend's file server. */
export function useMediaUrl(): (path: string) => string {
  const port = useVideoPort().data;
  return (path: string) =>
    port ? `http://127.0.0.1:${port}/?f=${encodeURIComponent(path)}` : '';
}

/** Refresh cached data when the backend reports it changed. */
export function useBackendInvalidation() {
  const qc = useQueryClient();
  useBackendEvent(['library_changed', 'racebox_done'], () => {
    qc.invalidateQueries({ queryKey: keys.library });
  });
  useBackendEvent(['auto_sync_done', 'channel_sync_done', 'second_camera_sync'], () => {
    qc.invalidateQueries({ queryKey: keys.config });
    qc.invalidateQueries({ queryKey: keys.library });
  });
  // A session's result arrives before the whole run is done: show it at once.
  useBackendEvent<{ status: string; csv_path: string; offset?: number }>('auto_sync_progress', e => {
    if (e.status === 'done' && e.offset != null) {
      patchLibrarySession(e.csv_path, { sync_offset: e.offset, sync_source: 'auto', auto_sync_failed: false });
    } else if (e.status === 'failed') {
      patchLibrarySession(e.csv_path, { auto_sync_failed: true });
    }
  });
  useBackendEvent<{ status: string; csv_path: string }>('channel_sync_progress', e => {
    if (e.status === 'done' || e.status === 'failed') {
      qc.invalidateQueries({ queryKey: keys.library });
      invalidateSession(e.csv_path);
    }
  });
}
