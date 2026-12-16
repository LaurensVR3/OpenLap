/**
 * Background work in the title bar: what the backend is busy with (scan,
 * auto-sync, second-file sync, RaceBox download, export, AIM reader), with
 * progress, a way to stop it and a way to go where it is shown.
 */
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { Loader2, Square } from 'lucide-react';
import { api } from '@/backend/api';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Progress } from '@/components/ui/progress';
import { useActivity, type ActivityKind } from '@/stores/activity';
import { cancelExport } from '@/features/video/exporting';

const ORDER: ActivityKind[] = ['export', 'racebox', 'autoSync', 'channelSync', 'scan', 'aimDll'];
const WHERE: Partial<Record<ActivityKind, string>> = {
  export: '/video', racebox: '/settings', aimDll: '/settings', autoSync: '/data', channelSync: '/data', scan: '/data',
};
const STOP: Partial<Record<ActivityKind, () => unknown>> = {
  export: cancelExport,
  racebox: () => api.cancelRaceboxDownload(),
  autoSync: () => api.cancelAutoSync(),
  channelSync: () => api.cancelChannelSync(),
};

export function ActivityIndicator() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const items = useActivity(s => s.items);
  const running = ORDER.filter(k => items[k].running);
  if (!running.length) return null;
  const first = items[running[0]];
  const pct = first.progress != null ? ` ${Math.round(first.progress * 100)}%` : '';

  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="flex h-8 max-w-64 items-center gap-2 rounded-md px-2.5 text-[13px] text-muted-foreground hover:bg-accent hover:text-foreground"
          aria-label={t('activity.busy')}
        >
          <Loader2 className="size-4 shrink-0 animate-spin text-brand-text" />
          <span className="truncate">{t(`activity.kind.${running[0]}`)}{pct}</span>
          {running.length > 1 && <span className="rounded-full bg-muted px-1.5 text-2xs tabular">+{running.length - 1}</span>}
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-96 p-0">
        <ul className="divide-y">
          {running.map(k => {
            const a = items[k];
            const stop = STOP[k];
            return (
              <li key={k} className="flex flex-col gap-1.5 px-3.5 py-3">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-medium">{t(`activity.kind.${k}`)}</span>
                  <span className="ml-auto flex items-center gap-1">
                    {WHERE[k] && (
                      <Button variant="ghost" size="xs" onClick={() => navigate(WHERE[k]!)}>{t('activity.show')}</Button>
                    )}
                    {stop && (
                      <Button variant="ghost" size="xs" className="text-muted-foreground" onClick={() => stop()}>
                        <Square /> {t('common.stop')}
                      </Button>
                    )}
                  </span>
                </div>
                {a.progress != null && <Progress value={a.progress * 100} />}
                {a.message && <p className="line-clamp-2 text-xs text-muted-foreground">{a.message}</p>}
              </li>
            );
          })}
        </ul>
      </PopoverContent>
    </Popover>
  );
}
