/**
 * Server state for the UI: TanStack Query keys and hooks over api.ts. The
 * backend's push events invalidate what they change (useBackendInvalidation,
 * mounted once in the app shell).
 */
import { QueryClient, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from './api';
import { useBackendEvent } from './events';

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
  sessions: ['sessions'] as const,
  meta: (csv: string) => ['meta', csv] as const,
  laps: (csv: string) => ['laps', csv] as const,
  about: ['about'] as const,
  update: ['update'] as const,
  encoders: ['encoders'] as const,
  presets: ['presets'] as const,
};

export function useConfig() {
  return useQuery({ queryKey: keys.config, queryFn: api.getConfig });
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

/** Refresh cached data when the backend reports it changed. */
export function useBackendInvalidation() {
  const qc = useQueryClient();
  useBackendEvent(['auto_sync_done', 'channel_sync_done', 'second_camera_sync', 'racebox_done'], () => {
    qc.invalidateQueries({ queryKey: keys.config });
    qc.invalidateQueries({ queryKey: keys.sessions });
  });
}
