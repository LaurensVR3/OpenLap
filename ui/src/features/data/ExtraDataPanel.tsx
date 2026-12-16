import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { Camera, FileStack, FolderOpen, Loader2, Sparkles, Trash2 } from 'lucide-react';
import { api } from '@/backend/api';
import { invalidateSession, keys, patchLibrarySession, queryClient, useFileChannels } from '@/backend/queries';
import type { ChannelInfo, LibrarySession } from '@/backend/types';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { useActivity } from '@/stores/activity';
import { baseName, fmtDelta } from '@/lib/format';
import { cn } from '@/lib/utils';
import { VIDEO_FILTER } from './VideoSyncPanel';

export const TELEMETRY_FILTER = 'Telemetry Files (*.ld;*.csv;*.xrk;*.gpx;*.vbo;*.uni;*.tsv)';

function Section({ icon: Icon, title, hint, children }: {
  icon: typeof Camera; title: string; hint: string; children: React.ReactNode;
}) {
  return (
    <section className="rounded-lg border bg-card p-4">
      <div className="flex items-center gap-2">
        <Icon className="size-4 text-muted-foreground" />
        <h3 className="text-[13px] font-semibold">{title}</h3>
      </div>
      <p className="mt-1 text-xs text-muted-foreground">{hint}</p>
      <div className="mt-3">{children}</div>
    </section>
  );
}

/** A number field that saves on Enter or when it loses focus. */
function OffsetField({ value, onSave, step = 0.001, label, id }: {
  value: number | null | undefined; onSave: (v: number) => void; step?: number; label: string; id: string;
}) {
  const [text, setText] = useState('');
  const digits = step < 0.01 ? 3 : 2;
  useEffect(() => setText(value != null ? value.toFixed(digits) : ''), [value, digits]);
  const commit = () => {
    const v = parseFloat(text.replace(',', '.'));
    if (Number.isFinite(v) && v !== value) onSave(v);
    else setText(value != null ? value.toFixed(digits) : '');
  };
  return (
    <div className="flex items-center gap-2">
      <Label htmlFor={id} className="text-xs text-muted-foreground">{label}</Label>
      <Input
        id={id}
        className="h-8 w-28 font-mono text-xs tabular"
        inputMode="decimal"
        value={text}
        placeholder="0.000"
        onChange={e => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={e => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
      />
      <span className="text-xs text-muted-foreground">s</span>
    </div>
  );
}

function ChannelList({ title, path, channels, showAll }: {
  title: string; path: string; channels: ChannelInfo[] | undefined; showAll: boolean;
}) {
  const { t } = useTranslation();
  const list = useMemo(
    () => (channels || []).filter(c => showAll || !c.noisy).sort((a, b) => a.label.localeCompare(b.label)),
    [channels, showAll],
  );
  return (
    <div className="min-w-0">
      <div className="truncate pb-1.5 text-2xs font-medium tracking-wide text-muted-foreground uppercase" title={path}>
        {title}
      </div>
      {!channels ? (
        <Loader2 className="size-4 animate-spin text-muted-foreground" />
      ) : list.length === 0 ? (
        <p className="text-xs text-muted-foreground">{t('extra.noChannels')}</p>
      ) : (
        <ul className="flex flex-wrap gap-1">
          {list.map(c => (
            <li key={c.key} title={c.key} className="rounded bg-muted px-1.5 py-0.5 text-2xs">
              {c.label}
              {c.unit && <span className="ml-1 text-muted-foreground">{c.unit}</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function SecondaryTelemetry({ s }: { s: LibrarySession }) {
  const { t } = useTranslation();
  const csv = s.csv_path;
  const sec = s.secondary;
  const sync = useActivity(a => a.items.channelSync);
  const syncing = sync.running && sync.csv === csv;
  const [showAll, setShowAll] = useState(false);
  const primary = useFileChannels(sec ? csv : null);
  const second = useFileChannels(sec?.path);

  const changed = () => {
    invalidateSession(csv);
    queryClient.invalidateQueries({ queryKey: keys.config });
  };

  const attach = async () => {
    const path = await api.openFileDialog([TELEMETRY_FILTER], baseDir(csv)).catch(() => null);
    if (!path) return;
    if (path === csv) {
      toast.error(t('extra.sameFile'));
      return;
    }
    await api.setSecondaryFile(csv, path);
    patchLibrarySession(csv, { secondary: { path, offset: null, source: null, failed: false } });
    changed();
    const r = await api.startChannelSync([{ csv_path: csv }]);
    if (!r.queued) toast.info(t('extra.syncBusy'));
  };
  const remove = async () => {
    await api.setSecondaryFile(csv, '');
    patchLibrarySession(csv, { secondary: null });
    changed();
  };
  const setOffset = async (v: number) => {
    await api.setSecondaryOffset(csv, v);
    patchLibrarySession(csv, { secondary: sec && { ...sec, offset: v, source: 'user', failed: false } });
    changed();
  };
  const autoSync = async () => {
    if (sec?.offset != null) {
      // start_channel_sync only takes sessions without an offset.
      await api.setSecondaryFile(csv, sec.path);
      patchLibrarySession(csv, { secondary: { ...sec, offset: null, source: null, failed: false } });
    }
    const r = await api.startChannelSync([{ csv_path: csv }]);
    if (!r.queued) toast.info(t('extra.syncBusy'));
  };

  return (
    <Section icon={FileStack} title={t('extra.secondaryTitle')} hint={t('extra.secondaryHint')}>
      {!sec ? (
        <Button size="sm" variant="outline" onClick={attach}><FolderOpen /> {t('extra.attach')}</Button>
      ) : (
        <div className="flex flex-col gap-3">
          <div className="flex items-center gap-2 text-[13px]">
            <span className="truncate font-medium" title={sec.path}>{baseName(sec.path)}</span>
            <span className={cn(
              'shrink-0 rounded-full px-1.5 py-0.5 text-2xs font-medium',
              syncing ? 'bg-info-soft text-info'
                : sec.offset == null ? (sec.failed ? 'bg-danger-soft text-destructive' : 'bg-muted text-muted-foreground')
                  : sec.source === 'auto' ? 'bg-info-soft text-info' : 'bg-success-soft text-success',
            )}>
              {syncing ? t('extra.syncing')
                : sec.offset == null ? (sec.failed ? t('extra.syncFailed') : t('extra.notSynced'))
                  : sec.source === 'auto' ? t('extra.autoSynced', { offset: fmtDelta(sec.offset) })
                    : t('extra.userSynced', { offset: fmtDelta(sec.offset) })}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <OffsetField id="sec-offset" label={t('extra.offset')} value={sec.offset} onSave={setOffset} />
            <Button size="sm" variant="outline" onClick={autoSync} disabled={syncing}>
              {syncing ? <Loader2 className="animate-spin" /> : <Sparkles />} {t('extra.autoSync')}
            </Button>
            <Button size="sm" variant="ghost" onClick={remove}><Trash2 /> {t('extra.remove')}</Button>
          </div>
          <p className="text-2xs text-muted-foreground">{t('extra.offsetHint')}</p>
          <div className="flex items-center justify-between border-t pt-3">
            <span className="text-xs font-medium">{t('extra.channels')}</span>
            <label className="flex items-center gap-2 text-xs text-muted-foreground">
              <Switch size="sm" checked={showAll} onCheckedChange={setShowAll} />
              {t('extra.showAll')}
            </label>
          </div>
          <div className="grid max-h-72 grid-cols-1 gap-4 overflow-y-auto sm:grid-cols-2">
            <ChannelList title={baseName(csv)} path={csv} channels={primary.data} showAll={showAll} />
            <ChannelList title={baseName(sec.path)} path={sec.path} channels={second.data} showAll={showAll} />
          </div>
        </div>
      )}
    </Section>
  );
}

function SecondCamera({ s }: { s: LibrarySession }) {
  const { t } = useTranslation();
  const csv = s.csv_path;
  const cam = s.second_camera;
  const others = s.other_videos || [];
  const [pick, setPick] = useState(0);

  const use = async (paths: string[]) => {
    const r = await api.setSecondCamera(csv, paths);
    patchLibrarySession(csv, { second_camera: paths.length ? (r as LibrarySession['second_camera']) : null });
    queryClient.invalidateQueries({ queryKey: keys.config });
  };
  const browse = async () => {
    const p = await api.openFileDialog([VIDEO_FILTER], s.video_paths[0] || '').catch(() => null);
    if (p) use([p]);
  };
  const setOffset = async (v: number) => {
    await api.setSecondCameraOffset(csv, v);
    patchLibrarySession(csv, { second_camera: cam && { ...cam, offset: v, source: 'user' } });
    queryClient.invalidateQueries({ queryKey: keys.config });
  };

  return (
    <Section icon={Camera} title={t('extra.cameraTitle')} hint={t('extra.cameraHint')}>
      {cam ? (
        <div className="flex flex-col gap-3">
          <div className="flex items-center gap-2 text-[13px]">
            <span className="truncate font-medium" title={cam.paths.join('\n')}>
              {cam.paths.map(baseName).join(', ')}
            </span>
            <span className={cn(
              'shrink-0 rounded-full px-1.5 py-0.5 text-2xs font-medium',
              cam.offset == null ? 'bg-info-soft text-info' : cam.source === 'user' ? 'bg-success-soft text-success' : 'bg-info-soft text-info',
            )}>
              {cam.offset == null ? t('extra.camSyncing')
                : cam.source === 'user' ? t('extra.userSynced', { offset: fmtDelta(cam.offset, 2) })
                  : t('extra.audioSynced', { offset: fmtDelta(cam.offset, 2) })}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <OffsetField id="cam-offset" label={t('extra.camOffset')} value={cam.offset} step={0.01} onSave={setOffset} />
            <Button size="sm" variant="outline" onClick={browse}><FolderOpen /> {t('extra.change')}</Button>
            <Button size="sm" variant="ghost" onClick={() => use([])}><Trash2 /> {t('extra.remove')}</Button>
          </div>
          <p className="text-2xs text-muted-foreground">{t('extra.camOffsetHint')}</p>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          {others.length > 0 && (
            <>
              <select
                className="h-8 max-w-56 rounded-md border bg-background px-2 text-xs"
                value={pick}
                onChange={e => setPick(Number(e.target.value))}
                aria-label={t('extra.foundRecordings')}
              >
                {others.map((paths, i) => (
                  <option key={i} value={i}>
                    {baseName(paths[0])}{paths.length > 1 ? ` (+${paths.length - 1})` : ''}
                  </option>
                ))}
              </select>
              <Button size="sm" onClick={() => use(others[pick] || [])}>{t('extra.use')}</Button>
            </>
          )}
          <Button size="sm" variant="outline" onClick={browse}><FolderOpen /> {t('extra.browse')}</Button>
          {others.length > 0 && (
            <span className="text-xs text-muted-foreground">{t('extra.otherFound', { count: others.length })}</span>
          )}
        </div>
      )}
    </Section>
  );
}

function baseDir(p: string): string {
  const i = Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\'));
  return i > 0 ? p.slice(0, i) : '';
}

/** A second telemetry file merged into this one, and a second camera. */
export function ExtraDataPanel({ s }: { s: LibrarySession }) {
  return (
    <div className="flex flex-col gap-3">
      <SecondaryTelemetry s={s} />
      {(s.matched || s.second_camera || s.other_videos?.length > 0) && <SecondCamera s={s} />}
    </div>
  );
}
