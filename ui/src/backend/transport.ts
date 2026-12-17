/**
 * How the UI reaches the Python backend.
 *
 *  - In the app (Tauri): `py_call` through the Rust shell, which passes the
 *    call to the backend over its stdio; events arrive as the Tauri event
 *    `openlap`, the backend's state as `backend-status`.
 *  - In a browser during development (`npm run dev` + `python -m openlap
 *    --serve-http`): the same calls over HTTP, events over Server-Sent Events.
 *  - In tests: whatever setTransport() installs.
 */

export interface BackendError {
  name: string;
  message: string;
}

export interface BackendStatus {
  connected: boolean;
  version: string | null;
  message: string | null;
}

export interface BackendEvent {
  type: string;
  [key: string]: unknown;
}

export interface Transport {
  call<T = unknown>(method: string, args: unknown[]): Promise<T>;
  /** Every backend event; returns an unsubscribe function. */
  onEvent(cb: (e: BackendEvent) => void): () => void;
  onStatus(cb: (s: BackendStatus) => void): () => void;
  status(): Promise<BackendStatus>;
  /** True inside the Tauri app (native windows, dialogs). */
  readonly native: boolean;
}

export class BackendCallError extends Error {
  constructor(method: string, err: Partial<BackendError> | undefined) {
    super(err?.message || `${method} failed`);
    this.name = err?.name || 'BackendError';
  }
}

export function isTauri(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

function tauriTransport(): Transport {
  return {
    native: true,
    async call<T>(method: string, args: unknown[]) {
      const { invoke } = await import('@tauri-apps/api/core');
      try {
        return await invoke<T>('py_call', { method, args });
      } catch (e) {
        throw new BackendCallError(method, e as BackendError);
      }
    },
    onEvent(cb) {
      let un: (() => void) | null = null;
      let cancelled = false;
      import('@tauri-apps/api/event').then(({ listen }) =>
        listen<BackendEvent>('openlap', e => cb(e.payload)).then(u => {
          if (cancelled) u();
          else un = u;
        }),
      );
      return () => {
        cancelled = true;
        un?.();
      };
    },
    onStatus(cb) {
      let un: (() => void) | null = null;
      let cancelled = false;
      import('@tauri-apps/api/event').then(({ listen }) =>
        listen<BackendStatus>('backend-status', e => cb(e.payload)).then(u => {
          if (cancelled) u();
          else un = u;
        }),
      );
      return () => {
        cancelled = true;
        un?.();
      };
    },
    async status() {
      const { invoke } = await import('@tauri-apps/api/core');
      return invoke<BackendStatus>('backend_status');
    },
  };
}

/** The development bridge (ipc_server.serve_http). */
function httpTransport(base: string): Transport {
  const eventCbs = new Set<(e: BackendEvent) => void>();
  const statusCbs = new Set<(s: BackendStatus) => void>();
  let current: BackendStatus = { connected: false, version: null, message: 'Connecting…' };
  let source: EventSource | null = null;

  const setStatus = (s: BackendStatus) => {
    current = s;
    statusCbs.forEach(cb => cb(s));
  };
  const connect = () => {
    if (source) return;
    source = new EventSource(`${base}/events`);
    source.addEventListener('ready', ev => {
      const d = JSON.parse((ev as MessageEvent).data);
      setStatus({ connected: true, version: d.version ?? null, message: null });
    });
    source.onmessage = ev => {
      const payload = JSON.parse(ev.data) as BackendEvent;
      eventCbs.forEach(cb => cb(payload));
    };
    source.onerror = () => {
      if (current.connected)
        setStatus({ connected: false, version: null, message: 'Development backend not reachable' });
    };
  };

  return {
    native: false,
    async call<T>(method: string, args: unknown[]) {
      const r = await fetch(`${base}/rpc`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-OpenLap': '1' },
        body: JSON.stringify({ method, args }),
      });
      const body = await r.json();
      if (!body.ok) throw new BackendCallError(method, body.error);
      return body.result as T;
    },
    onEvent(cb) {
      connect();
      eventCbs.add(cb);
      return () => eventCbs.delete(cb);
    },
    onStatus(cb) {
      connect();
      statusCbs.add(cb);
      return () => statusCbs.delete(cb);
    },
    async status() {
      connect();
      return current;
    },
  };
}

let transport: Transport | null = null;

export function getTransport(): Transport {
  if (!transport) {
    transport = isTauri()
      ? tauriTransport()
      : httpTransport(import.meta.env.VITE_BACKEND_URL || 'http://127.0.0.1:8765');
  }
  return transport;
}

/** Tests: install a fake backend. */
export function setTransport(t: Transport | null) {
  transport = t;
}
