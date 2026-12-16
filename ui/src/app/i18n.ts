/**
 * Every UI string goes through t(). English is the only catalog for now;
 * a language is added by adding locales/<code>/translation.json here.
 * Messages the backend sends (logs, scan status) stay in English.
 */
import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import en from '@/locales/en/translation.json';

export const LANGUAGES: { code: string; name: string }[] = [{ code: 'en', name: 'English' }];

export function initI18n(language: string) {
  if (i18n.isInitialized) return i18n;
  i18n.use(initReactI18next).init({
    resources: { en: { translation: en } },
    lng: LANGUAGES.some(l => l.code === language) ? language : 'en',
    fallbackLng: 'en',
    interpolation: { escapeValue: false },   // React escapes
    returnNull: false,
  });
  return i18n;
}

export default i18n;
