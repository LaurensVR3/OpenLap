/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Development bridge to `python main.py --serve-http` (browser only). */
  readonly VITE_BACKEND_URL?: string;
}
