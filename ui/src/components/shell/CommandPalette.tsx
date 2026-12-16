import { useEffect } from 'react';
import { useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { CloudDownload, FolderSearch, Monitor, Moon, Palette, Play, Sun } from 'lucide-react';
import { api } from '@/backend/api';
import { scanLibrary } from '@/backend/library';
import { startExport } from '@/features/video/exporting';
import { useExportQueue } from '@/stores/exportQueue';
import {
  CommandDialog, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList, CommandShortcut,
} from '@/components/ui/command';
import { useResolvedTheme } from '@/design/theme';
import { usePrefs } from '@/stores/prefs';
import { useUi } from '@/stores/ui';
import { NAV } from './nav';
import { platform } from './window';

export interface PaletteEntry {
  id: string;
  group: string;
  label: string;
  hint?: string;
  icon?: React.ComponentType<{ className?: string }>;
  run: () => void;
}

const extraSources = new Set<() => PaletteEntry[]>();

/** Pages add entries (sessions, tracks, their own actions) while mounted. */
export function registerPaletteSource(source: () => PaletteEntry[]) {
  extraSources.add(source);
  return () => extraSources.delete(source);
}

/** Ctrl+K: go anywhere, run any command. Also Ctrl+1…4 for the tabs. */
export function CommandPalette() {
  const { t } = useTranslation();
  const open = useUi(s => s.commandOpen);
  const setOpen = useUi(s => s.setCommandOpen);
  const navigate = useNavigate();
  const setTheme = usePrefs(s => s.setTheme);
  const resolved = useResolvedTheme();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = platform === 'mac' ? e.metaKey : e.ctrlKey;
      if (!mod || e.altKey) return;
      if (e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setOpen(!useUi.getState().commandOpen);
        return;
      }
      const tab = NAV.find(n => n.shortcut === e.key);
      if (tab) {
        e.preventDefault();
        navigate(tab.to);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [navigate, setOpen]);

  const run = (fn: () => void) => {
    setOpen(false);
    fn();
  };
  const queued = useExportQueue(q => q.items.length);
  const actions: PaletteEntry[] = [
    { id: 'scan', group: t('command.actions'), label: t('command.scan'), icon: FolderSearch, run: () => { scanLibrary(); } },
    { id: 'racebox', group: t('command.actions'), label: t('command.racebox'), icon: CloudDownload, run: () => { api.downloadRaceboxSessions().catch(() => {}); } },
    ...(queued ? [{ id: 'export', group: t('command.actions'), label: t('command.export', { count: queued }), icon: Play, run: () => { startExport(); } }] : []),
  ];
  const extra = open ? [...actions, ...[...extraSources].flatMap(s => s())] : [];
  const groups = [...new Set(extra.map(e => e.group))];
  const modKey = platform === 'mac' ? '⌘' : 'Ctrl ';

  return (
    <CommandDialog open={open} onOpenChange={setOpen} title={t('app.search')} description={t('command.placeholder')}>
      <CommandInput placeholder={t('command.placeholder')} />
      <CommandList>
        <CommandEmpty>{t('command.empty')}</CommandEmpty>
        <CommandGroup heading={t('command.go')}>
          {NAV.map(n => (
            <CommandItem key={n.to} value={`go ${t(n.labelKey)}`} onSelect={() => run(() => navigate(n.to))}>
              <n.icon />
              {t(n.labelKey)}
              <CommandShortcut>{modKey}{n.shortcut}</CommandShortcut>
            </CommandItem>
          ))}
        </CommandGroup>
        {groups.map(g => (
          <CommandGroup key={g} heading={g}>
            {extra.filter(e => e.group === g).map(e => (
              <CommandItem key={e.id} value={`${e.label} ${e.hint ?? ''} ${e.id}`} onSelect={() => run(e.run)}>
                {e.icon && <e.icon />}
                <span className="truncate">{e.label}</span>
                {e.hint && <span className="ml-auto truncate text-xs text-muted-foreground">{e.hint}</span>}
              </CommandItem>
            ))}
          </CommandGroup>
        ))}
        <CommandGroup heading={t('command.theme')}>
          <CommandItem value="toggle theme light dark" onSelect={() => run(() => setTheme(resolved === 'dark' ? 'light' : 'dark'))}>
            {resolved === 'dark' ? <Sun /> : <Moon />}
            {t('command.toggleTheme')}
          </CommandItem>
          <CommandItem value="system theme" onSelect={() => run(() => setTheme('system'))}>
            <Monitor />
            {t('command.themeSystem')}
          </CommandItem>
          {import.meta.env.DEV && (
            <CommandItem value="design system gallery" onSelect={() => run(() => navigate('/design'))}>
              <Palette />
              {t('command.openDesign')}
            </CommandItem>
          )}
        </CommandGroup>
      </CommandList>
    </CommandDialog>
  );
}
