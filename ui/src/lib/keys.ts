/**
 * Page-wide keyboard shortcuts (the players' Space, arrows, [ ]...). They
 * are heard before the focused control, so Space plays the video even when
 * a button has focus, but never while typing, with a menu, list or dialog
 * open, or on a control that uses the key itself (tabs, sliders, lists).
 */
import { useEffect, useRef } from 'react';

const TYPING = 'input, textarea, select, [contenteditable=""], [contenteditable="true"]';
const OPEN = ['dialog', 'alertdialog', 'menu', 'listbox'].map(r => `[role=${r}]:not([data-state=closed])`).join(', ');
const OWN_KEYS = '[role=tab], [role=slider], [role=radio], [role=option], [role=menuitem], [role=combobox], [role=switch], [role=checkbox]';
/** Controls Space toggles: they keep it. */
const OWN_SPACE = '[role=switch], [role=checkbox], [role=radio], [role=option], [role=menuitem]';

/** *handler* returns true when it used the key. */
export function useGlobalKeys(handler: (e: KeyboardEvent) => boolean | void) {
  const ref = useRef(handler);
  ref.current = handler;
  useEffect(() => {
    let spaceUsed = false;
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el?.closest?.(TYPING) || document.querySelector(OPEN)) return;
      // A focused button would click on Space: play instead. Other keys stay
      // with controls that use them.
      if (el?.closest?.(e.key === ' ' ? OWN_SPACE : OWN_KEYS)) return;
      if (ref.current(e)) {
        e.preventDefault();
        e.stopPropagation();
        if (e.key === ' ') spaceUsed = true;
      }
    };
    // A button clicks on Space's keyup: not when Space was used here.
    const onUp = (e: KeyboardEvent) => {
      if (e.key === ' ' && spaceUsed) {
        spaceUsed = false;
        e.preventDefault();
        e.stopPropagation();
      }
    };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('keyup', onUp, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('keyup', onUp, true);
    };
  }, []);
}
