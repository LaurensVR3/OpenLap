import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { Camera, FolderSync, Unlink } from 'lucide-react';
import { api } from '@/backend/api';
import { scanLibrary } from '@/backend/library';
import { keys, queryClient, useConfig } from '@/backend/queries';
import type { LibrarySession } from '@/backend/types';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { baseName } from '@/lib/format';
import { cn } from '@/lib/utils';

/** "+2d 3h 15m" — a camera clock's error. */
export function fmtClockOffset(secs: number): string {
  const sign = secs < 0 ? '−' : '+';
  let s = Math.abs(Math.round(secs));
  const days = Math.floor(s / 86400);
  s -= days * 86400;
  const hrs = Math.floor(s / 3600);
  s -= hrs * 3600;
  const mins = Math.floor(s / 60);
  const parts: string[] = [];
  if (days) parts.push(`${days}d`);
  if (days || hrs) parts.push(`${hrs}h`);
  parts.push(`${mins}m`);
  return sign + parts.join(' ');
}

/**
 * Link a folder of camera clips to a day of sessions, for cameras whose
 * clock was never set: the clock error that lines the clips up with the
 * day's sessions is found and applied to every later scan.
 */
export function CameraLinkButton({ day, sessions }: { day: string; sessions: LibrarySession[] }) {
  const { t } = useTranslation();
  const config = useConfig().data;
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const linked = config?.linked_camera_folders?.find(e => e.day === day) ?? null;

  const link = async () => {
    setOpen(false);
    const folder = await api.openFolderDialog(config?.video_path || '').catch(() => null);
    if (!folder) return;
    setBusy(true);
    try {
      const r = await api.linkCameraFolder(
        day, folder, sessions.map(s => ({ csv_path: s.csv_path, csv_start: s.csv_start })),
      );
      queryClient.invalidateQueries({ queryKey: keys.config });
      toast.success(t('data.camLink.linked', {
        matched: r.matched_count, total: r.total_groups, offset: fmtClockOffset(r.offset_seconds),
      }));
      await scanLibrary();
    } catch (e) {
      toast.error(t('data.camLink.failed', { error: String((e as Error).message || e) }));
    } finally {
      setBusy(false);
    }
  };

  const unlink = async () => {
    if (!linked) return;
    setOpen(false);
    await api.unlinkCameraFolder(day, linked.folder);
    queryClient.invalidateQueries({ queryKey: keys.config });
    toast.success(t('data.camLink.unlinked'));
    await scanLibrary();
  };

  const trigger = (
    <Button
      variant="ghost"
      size="icon-xs"
      disabled={busy}
      aria-label={linked ? t('data.camLink.linkedTitle', { folder: baseName(linked.folder) }) : t('data.camLink.title')}
      title={linked ? t('data.camLink.linkedTitle', { folder: baseName(linked.folder) }) : t('data.camLink.title')}
      className={cn(linked ? 'text-brand-text' : 'text-muted-foreground/70')}
      onClick={linked ? undefined : link}
    >
      <Camera />
    </Button>
  );
  if (!linked) return trigger;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <PopoverContent align="end" className="w-72 p-3">
        <div className="text-[13px] font-medium">{t('data.camLink.heading')}</div>
        <p className="mt-1 text-xs break-all text-muted-foreground">{linked.folder}</p>
        <p className="mt-1 text-xs text-muted-foreground">
          {t('data.camLink.offset', { offset: fmtClockOffset(Number(linked.offset_seconds || 0)) })}
        </p>
        <div className="mt-3 flex gap-2">
          <Button size="sm" variant="outline" onClick={link}>
            <FolderSync /> {t('data.camLink.relink')}
          </Button>
          <Button size="sm" variant="ghost" onClick={unlink}>
            <Unlink /> {t('data.camLink.unlink')}
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
