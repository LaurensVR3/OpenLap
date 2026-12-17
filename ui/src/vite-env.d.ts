/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Development bridge to `python -m openlap --serve-http` (browser only). */
  readonly VITE_BACKEND_URL?: string;
}
