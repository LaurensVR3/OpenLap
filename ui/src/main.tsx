import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/inter';
import '@fontsource-variable/jetbrains-mono';
import '@/design/index.css';
import { initI18n } from '@/app/i18n';
import { App } from '@/app/App';
import { usePrefs } from '@/stores/prefs';

initI18n(usePrefs.getState().language);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
