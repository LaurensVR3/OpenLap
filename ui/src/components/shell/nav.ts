import { ChartSpline, Clapperboard, Database, Settings, type LucideIcon } from 'lucide-react';

export interface NavItem {
  to: string;
  labelKey: string;
  icon: LucideIcon;
  shortcut: string;
}

/** The four tabs of OpenLap 2.0, in order (Ctrl+1 … Ctrl+4). */
export const NAV: NavItem[] = [
  { to: '/data', labelKey: 'nav.data', icon: Database, shortcut: '1' },
  { to: '/telemetry', labelKey: 'nav.telemetry', icon: ChartSpline, shortcut: '2' },
  { to: '/video', labelKey: 'nav.video', icon: Clapperboard, shortcut: '3' },
  { to: '/settings', labelKey: 'nav.settings', icon: Settings, shortcut: '4' },
];
