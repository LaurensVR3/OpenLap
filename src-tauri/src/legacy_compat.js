// The 0.x UI (frontend/) inside the Tauri shell, until the React UI replaces
// it: window.pywebview.api.<method>(...) becomes a py_call, the backend's
// events arrive as the 'openlap' CustomEvents that UI listens for, and
// 'pywebviewready' fires once the page's scripts have run.
(function () {
  if (window.__OPENLAP_COMPAT__ || !window.__TAURI_INTERNALS__) return;
  // Only the app's own page (or, in `tauri dev`, Vite's: tauri.conf.json's
  // devUrl), not the windows the backend opens.
  if (!/^(tauri:|https?:\/\/tauri\.localhost\/|http:\/\/(127\.0\.0\.1|localhost):1420\/)/.test(location.href)) return;
  window.__OPENLAP_COMPAT__ = true;
  const T = window.__TAURI_INTERNALS__;

  const api = new Proxy({}, {
    get: (_, method) => (...args) =>
      T.invoke('py_call', { method: String(method), args }).catch(e => {
        const err = new Error((e && e.message) || String(e));
        err.name = (e && e.name) || 'Error';
        throw err;
      }),
  });
  window.pywebview = { api };

  const handler = T.transformCallback(ev => {
    window.dispatchEvent(new CustomEvent('openlap', { detail: ev.payload }));
  });
  T.invoke('plugin:event|listen', { event: 'openlap', target: { kind: 'Any' }, handler })
    .catch(e => console.error('openlap: event listen failed', e));

  document.addEventListener('DOMContentLoaded', () => {
    setTimeout(() => window.dispatchEvent(new Event('pywebviewready')), 0);
  });
})();
