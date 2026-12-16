import { useEffect, useRef, useSyncExternalStore } from 'react';
import { getTransport, type BackendEvent, type BackendStatus } from './transport';
import type { BackendEventType } from './types';

/** Run cb for every backend event of *type* while the component is mounted. */
export function useBackendEvent<P = Record<string, unknown>>(
  type: BackendEventType | BackendEventType[],
  cb: (payload: P & BackendEvent) => void,
) {
  const ref = useRef(cb);
  ref.current = cb;
  const key = Array.isArray(type) ? type.join(',') : type;
  useEffect(() => {
    const types = new Set(key.split(','));
    return getTransport().onEvent(e => {
      if (types.has(e.type)) ref.current(e as P & BackendEvent);
    });
  }, [key]);
}

// ── Backend status (one shared subscription) ───────────────────────────────
let status: BackendStatus = { connected: false, version: null, message: 'Starting…' };
const listeners = new Set<() => void>();
let started = false;

function start() {
  if (started) return;
  started = true;
  const t = getTransport();
  const set = (s: BackendStatus) => {
    status = s;
    listeners.forEach(l => l());
  };
  t.onStatus(set);
  t.status().then(set).catch(() => {});
}

export function useBackendStatus(): BackendStatus {
  return useSyncExternalStore(
    cb => {
      start();
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => status,
    () => status,
  );
}
