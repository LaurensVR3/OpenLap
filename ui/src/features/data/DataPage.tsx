import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { Database, FolderPlus, ListFilter, MousePointerClick, RefreshCw, Search, Sparkles, X } from 'lucide-react';
import { api } from '@/backend/api';
import { scanLibrary } from '@/backend/library';
import { keys, queryClient, useLibrary } from '@/backend/queries';
import type { LibrarySession } from '@/backend/types';
import { EmptyState } from '@/components/common/EmptyState';
import { syncState } from '@/components/common/SyncBadge';
import { registerPaletteSource } from '@/components/shell/CommandPalette';
import { Page, PageHeader } from '@/components/shell/PageHeader';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from '@/components/ui/resizable';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { useActivity } from '@/stores/activity';
import { useViewPref } from '@/stores/prefs';
import { useSelection } from '@/stores/selection';
import { fmtDay, dayKey } from '@/lib/dates';
import { fmtLapTime } from '@/lib/format';
import { findDuplicates, groupByDay, groupByTrack, matchesQuery } from './grouping';
import { SessionDetail } from './SessionDetail';
import { SessionList } from './SessionList';
import { TracksView } from './TracksView';

type Filter = 'all' | 'attention' | 'video' | 'novideo';

function passes(s: LibrarySession, f: Filter): boolean {
  if (f === 'all') return true;
  const st = syncState(s);
  if (f === 'novideo') return st === 'novideo';
  if (f === 'video') return st !== 'novideo';
  return st === 'review' || st === 'failed' || st === 'unset' || s.needs_conversion;
}

export function DataPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const lib = useLibrary();
  const scan = useActivity(a => a.items.scan);
  const autoSync = useActivity(a => a.items.autoSync);
  const selected = useSelection(s => s.csv);
  const select = useSelection(s => s.select);
  const [view, setView] = useViewPref<'sessions' | 'tracks'>('data.view', 'sessions');
  const [filter, setFilter] = useViewPref<Filter>('data.filter', 'all');
  const [query, setQuery] = useState('');
  const [trackOnly, setTrackOnly] = useState<string | null>(null);

  const sessions = lib.data?.sessions ?? [];
  const shown = useMemo(
    () => sessions.filter(s =>
      passes(s, filter) && matchesQuery(s, query) && (trackOnly == null || s.track.trim().toLowerCase() === trackOnly)),
    [sessions, filter, query, trackOnly],
  );
  const duplicates = useMemo(() => findDuplicates(sessions), [sessions]);
  const days = useMemo(() => groupByDay(shown, duplicates), [shown, duplicates]);
  const tracks = useMemo(
    () => groupByTrack(sessions.filter(s => matchesQuery(s, query)), duplicates),
    [sessions, query, duplicates],
  );
  const current = sessions.find(s => s.csv_path === selected);
  const attention = useMemo(
    () => sessions.filter(s => passes(s, 'attention') && !duplicates.has(s.csv_path)).length,
    [sessions, duplicates],
  );

  // Pick the newest session when nothing (or something gone) is selected.
  useEffect(() => {
    if (!lib.data || current) return;
    const first = days[0]?.sessions[0];
    if (first) select(first.csv_path);
  }, [lib.data, current, days, select]);

  const openInTelemetry = useCallback((csv: string) => {
    select(csv);
    navigate('/telemetry');
  }, [navigate, select]);

  useEffect(() => {
    const off = registerPaletteSource(() => {
    const group = t('command.sessions');
    return sessions.slice(0, 400).map(s => ({
      id: `session:${s.csv_path}`,
      group,
      label: `${s.track || t('data.noTrackName')} · ${fmtDay(dayKey(s.csv_start))}`,
      hint: s.best != null ? fmtLapTime(s.best) : undefined,
      icon: Database,
      run: () => { setView('sessions'); select(s.csv_path); },
    }));
    });
    return () => { off(); };
  }, [sessions, select, setView, t]);

  const subtitle = (() => {
    if (scan.running) return scan.message || t('activity.scanning');
    if (autoSync.running) return autoSync.message;
    if (!lib.data) return t('pages.data.subtitle');
    const tracksN = tracks.filter(g => g.key).length;
    return t('data.summary', { count: sessions.length - duplicates.size, tracks: tracksN });
  })();

  const addFolder = async () => {
    const cfg = queryClient.getQueryData<{ telemetry_path?: string }>(keys.config);
    const folder = await api.openFolderDialog(cfg?.telemetry_path || '').catch(() => null);
    if (!folder) return;
    await api.saveConfig({ telemetry_path: folder });
    await queryClient.invalidateQueries({ queryKey: keys.config });
    await scanLibrary();
  };

  const header = (
    <PageHeader
      icon={Database}
      title={t('pages.data.title')}
      subtitle={subtitle}
      actions={
        <Button variant="outline" size="sm" onClick={() => scanLibrary()} disabled={scan.running}>
          <RefreshCw className={scan.running ? 'animate-spin' : undefined} />
          {scan.running ? t('data.scanning') : t('data.scan')}
        </Button>
      }
    />
  );

  if (lib.isLoading) {
    return (
      <Page header={header} className="flex flex-col gap-2 p-6">
        {Array.from({ length: 8 }, (_, i) => <Skeleton key={i} className="h-10 w-full" />)}
      </Page>
    );
  }

  if (!sessions.length) {
    const noFolders = !lib.data?.folders?.length;
    return (
      <Page header={header}>
        <EmptyState
          icon={noFolders ? FolderPlus : Search}
          title={noFolders ? t('data.emptyNoFolders') : scan.running ? t('data.scanning') : t('data.emptyNoSessions')}
          description={noFolders ? t('data.emptyNoFoldersHint') : t('data.emptyNoSessionsHint', { folders: lib.data?.folders.join(', ') })}
          action={
            <div className="flex gap-2">
              <Button onClick={addFolder}><FolderPlus /> {t('data.chooseFolder')}</Button>
              <Button variant="outline" onClick={() => navigate('/settings')}>{t('data.openSettings')}</Button>
            </div>
          }
        />
      </Page>
    );
  }

  return (
    <Page header={header} className="pt-3">
      <div className="flex h-full min-h-0 flex-col">
        <div className="flex shrink-0 items-center gap-3 border-b px-6 pb-0">
          <Tabs value={view} onValueChange={v => setView(v as 'sessions' | 'tracks')}>
            <TabsList variant="line" className="h-10">
              <TabsTrigger value="sessions">{t('data.sessions')}</TabsTrigger>
              <TabsTrigger value="tracks">{t('data.tracks')}</TabsTrigger>
            </TabsList>
          </Tabs>
          <div className="ml-auto flex items-center gap-2 pb-1.5">
            {view === 'sessions' && trackOnly != null && (
              <span className="inline-flex h-7 items-center gap-1 rounded-md bg-brand-soft pr-1 pl-2.5 text-xs font-medium">
                {tracks.find(g => g.key === trackOnly)?.name || t('data.noTrackName')}
                <button className="rounded p-0.5 hover:bg-background/60" onClick={() => setTrackOnly(null)} aria-label={t('common.clear')}>
                  <X className="size-3.5" />
                </button>
              </span>
            )}
            {view === 'sessions' && (
              <ToggleGroup
                type="single"
                size="sm"
                variant="outline"
                value={filter}
                onValueChange={v => v && setFilter(v as Filter)}
                aria-label={t('data.filter')}
              >
                <ToggleGroupItem value="all" className="px-2.5 text-xs">{t('data.filterAll')}</ToggleGroupItem>
                <ToggleGroupItem value="attention" className="px-2.5 text-xs">
                  {t('data.filterAttention')}
                  {attention > 0 && <span className="rounded-full bg-warning-soft px-1.5 text-2xs text-warning tabular">{attention}</span>}
                </ToggleGroupItem>
                <ToggleGroupItem value="video" className="px-2.5 text-xs">{t('data.filterVideo')}</ToggleGroupItem>
                <ToggleGroupItem value="novideo" className="px-2.5 text-xs">{t('data.filterNoVideo')}</ToggleGroupItem>
              </ToggleGroup>
            )}
            <div className="relative">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={query}
                onChange={e => setQuery(e.target.value)}
                onKeyDown={e => e.key === 'Escape' && setQuery('')}
                placeholder={t('data.search')}
                className="h-8 w-56 pr-7 pl-8 text-[13px]"
                aria-label={t('data.search')}
              />
              {query && (
                <button className="absolute top-1/2 right-2 -translate-y-1/2 text-muted-foreground hover:text-foreground" onClick={() => setQuery('')} aria-label={t('common.clear')}>
                  <X className="size-3.5" />
                </button>
              )}
            </div>
          </div>
        </div>

        {view === 'tracks' ? (
          <TracksView groups={tracks} onOpen={g => { setTrackOnly(g.key); setQuery(''); setFilter('all'); setView('sessions'); }} />
        ) : (
          <ResizablePanelGroup orientation="horizontal" id="data-split" className="min-h-0 flex-1">
            <ResizablePanel id="list" defaultSize="52%" minSize="32%">
              {shown.length ? (
                <SessionList groups={days} duplicates={duplicates} selected={selected} onSelect={csv => select(csv)} onOpen={openInTelemetry} />
              ) : (
                <EmptyState
                  icon={ListFilter}
                  title={t('data.noMatch')}
                  action={<Button variant="outline" size="sm" onClick={() => { setQuery(''); setFilter('all'); setTrackOnly(null); }}>{t('data.clearFilters')}</Button>}
                />
              )}
            </ResizablePanel>
            <ResizableHandle />
            <ResizablePanel id="detail" defaultSize="48%" minSize="30%">
              {current ? (
                <SessionDetail key={current.csv_path} s={current} />
              ) : (
                <EmptyState icon={MousePointerClick} title={t('data.pickSession')} />
              )}
            </ResizablePanel>
          </ResizablePanelGroup>
        )}
        {autoSync.running && (
          <div className="flex shrink-0 items-center gap-2 border-t bg-info-soft px-6 py-1.5 text-xs text-info">
            <Sparkles className="size-3.5 animate-pulse" />
            <span className="truncate">{autoSync.message}</span>
            <Button variant="ghost" size="xs" className="ml-auto text-info" onClick={() => api.cancelAutoSync()}>
              {t('common.stop')}
            </Button>
          </div>
        )}
      </div>
    </Page>
  );
}
