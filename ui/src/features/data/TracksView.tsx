import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { ArrowRight, MapPin, Pencil } from 'lucide-react';
import { api } from '@/backend/api';
import { keys, queryClient } from '@/backend/queries';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { fmtAgo, fmtDay, dayKey } from '@/lib/dates';
import { fmtLapTime } from '@/lib/format';
import { cn } from '@/lib/utils';
import type { TrackGroup } from './grouping';

/** Every circuit driven, with its best lap and when it was last driven. */
export function TracksView({ groups, onOpen }: { groups: TrackGroup[]; onOpen: (g: TrackGroup) => void }) {
  const { t } = useTranslation();
  return (
    <div className="h-full overflow-y-auto">
      <div className="grid h-8 grid-cols-[minmax(0,1fr)_5rem_4rem_6rem_8rem_4.5rem] items-center gap-3 border-b px-4 text-2xs font-medium tracking-wide text-muted-foreground uppercase">
        <span>{t('tracks.track')}</span>
        <span className="text-right">{t('tracks.sessions')}</span>
        <span className="text-right">{t('tracks.days')}</span>
        <span className="text-right">{t('tracks.best')}</span>
        <span>{t('tracks.last')}</span>
        <span />
      </div>
      {groups.map(g => <TrackRow key={g.key || '_'} g={g} onOpen={onOpen} />)}
    </div>
  );
}

function TrackRow({ g, onOpen }: { g: TrackGroup; onOpen: (g: TrackGroup) => void }) {
  const { t } = useTranslation();
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(g.name);
  const bestSession = g.sessions.find(s => s.csv_path === g.bestCsv);

  const rename = async () => {
    setEditing(false);
    const n = name.trim();
    if (!n || n === g.name) { setName(g.name); return; }
    await api.renameTrack(g.sessions.map(s => s.csv_path), n);
    await queryClient.invalidateQueries({ queryKey: keys.library });
    toast.success(t('detail.renamedAll', { count: g.sessions.length, name: n }));
  };

  return (
    <div
      onDoubleClick={() => !editing && onOpen(g)}
      className="group grid h-11 grid-cols-[minmax(0,1fr)_5rem_4rem_6rem_8rem_4.5rem] items-center gap-3 border-b border-border/50 px-4 text-[13px] hover:bg-accent/60"
    >
      <span className="flex min-w-0 items-center gap-2">
        <MapPin className="size-4 shrink-0 text-brand-text" />
        {editing ? (
          <Input
            autoFocus
            value={name}
            onChange={e => setName(e.target.value)}
            onBlur={rename}
            onKeyDown={e => {
              if (e.key === 'Enter') rename();
              if (e.key === 'Escape') { setName(g.name); setEditing(false); }
            }}
            className="h-7 max-w-xs"
          />
        ) : (
          <>
            <span className={cn('truncate font-medium', !g.name && 'text-muted-foreground italic')}>
              {g.name || t('data.noTrackName')}
            </span>
            <Button
              variant="ghost"
              size="icon-xs"
              className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
              title={t('tracks.renameAll')}
              onClick={() => setEditing(true)}
            >
              <Pencil />
            </Button>
          </>
        )}
      </span>
      <span className="text-right tabular text-muted-foreground">{g.sessions.length}</span>
      <span className="text-right tabular text-muted-foreground">{g.days}</span>
      <span
        className="text-right font-semibold text-brand-text tabular"
        title={bestSession ? fmtDay(dayKey(bestSession.csv_start)) : undefined}
      >
        {fmtLapTime(g.best)}
      </span>
      <span className="truncate text-xs text-muted-foreground">{fmtAgo(g.last)}</span>
      <Button variant="ghost" size="xs" onClick={() => onOpen(g)}>
        {t('tracks.show')} <ArrowRight />
      </Button>
    </div>
  );
}
