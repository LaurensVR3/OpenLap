/**
 * Settings: appearance and units, folders, syncing, export quality, the
 * RaceBox cloud and AIM reader, and about. Every change is saved at once.
 * Ported from the 0.x Settings page (frontend/js/pages/settings.js).
 */
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  CircleCheck, CircleX, CloudDownload, Download, ExternalLink, Folder, FolderOpen, Info, Loader2, Monitor, Moon,
  RefreshCw, Settings as SettingsIcon, Square, Sun, X,
} from 'lucide-react';
import { api } from '@/backend/api';
import { scanLibrary } from '@/backend/library';
import { keys, queryClient, useAbout, useConfig } from '@/backend/queries';
import type { AppConfig, ConfigPatch, UpdateInfo } from '@/backend/types';
import { Page, PageHeader } from '@/components/shell/PageHeader';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Progress } from '@/components/ui/progress';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Slider } from '@/components/ui/slider';
import { Switch } from '@/components/ui/switch';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { cn } from '@/lib/utils';
import { useActivity } from '@/stores/activity';
import { usePrefs, type ThemePref } from '@/stores/prefs';

/** Save part of the config, and show it at once everywhere. */
async function saveConfig(patch: ConfigPatch) {
  queryClient.setQueryData<AppConfig>(keys.config, c => (c ? { ...c, ...patch } : c));
  try {
    await api.saveConfig(patch);
  } catch (e) {
    toast.error(String((e as Error)?.message || e));
  } finally {
    queryClient.invalidateQueries({ queryKey: keys.config });
  }
}

const SECTIONS = ['general', 'folders', 'sync', 'export', 'sources', 'about'] as const;

function Section({ id, title, description, children }: {
  id: string;
  title: string;
  description?: string;
  children: React.ReactNode;
}) {
  return (
    <section id={`settings-${id}`} className="scroll-mt-4 rounded-lg border bg-card">
      <header className="border-b px-5 py-3.5">
        <h2 className="text-sm font-semibold">{title}</h2>
        {description && <p className="mt-0.5 text-xs text-muted-foreground">{description}</p>}
      </header>
      <div className="divide-y">{children}</div>
    </section>
  );
}

function Field({ label, hint, htmlFor, children, wide }: {
  label: string;
  hint?: React.ReactNode;
  htmlFor?: string;
  children: React.ReactNode;
  wide?: boolean;
}) {
  return (
    <div className={cn('flex gap-x-6 gap-y-2 px-5 py-3.5', wide ? 'flex-col' : 'flex-col sm:flex-row sm:items-center')}>
      <div className="min-w-0 sm:w-64 sm:shrink-0">
        <Label htmlFor={htmlFor} className="text-sm font-medium">{label}</Label>
        {hint && <p className="mt-0.5 text-xs text-muted-foreground">{hint}</p>}
      </div>
      <div className="flex min-w-0 flex-1 items-center gap-2">{children}</div>
    </div>
  );
}

/** A folder: its path, Browse… and Clear. */
function FolderField({ label, hint, value, onChange, id }: {
  label: string;
  hint?: string;
  value: string;
  onChange: (v: string) => void;
  id: string;
}) {
  const { t } = useTranslation();
  return (
    <Field label={label} hint={hint} htmlFor={id}>
      <div className={cn('flex h-9 min-w-0 flex-1 items-center gap-2 rounded-md border px-3 font-mono text-xs', !value && 'text-muted-foreground')} id={id} title={value}>
        <Folder className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="truncate">{value || t('settings.notSet')}</span>
      </div>
      <Button
        variant="outline"
        size="sm"
        onClick={async () => {
          const dir = await api.openFolderDialog(value || '').catch(() => null);
          if (dir && dir !== value) onChange(dir);
        }}
      >
        {t('common.browse')}
      </Button>
      {value ? (
        <>
          <Button variant="ghost" size="icon-sm" title={t('settings.openFolder')} aria-label={t('settings.openFolder')} onClick={() => api.openFolder(value)}>
            <FolderOpen />
          </Button>
          <Button variant="ghost" size="icon-sm" title={t('settings.clearFolder')} aria-label={t('settings.clearFolder')} onClick={() => onChange('')}>
            <X />
          </Button>
        </>
      ) : <span className="w-[4.5rem]" />}
    </Field>
  );
}

function General({ cfg }: { cfg: AppConfig }) {
  const { t } = useTranslation();
  const theme = usePrefs(s => s.theme);
  const setTheme = usePrefs(s => s.setTheme);
  return (
    <Section id="general" title={t('settings.general')}>
      <Field label={t('settings.theme')}>
        <ToggleGroup type="single" variant="outline" value={theme} onValueChange={v => v && setTheme(v as ThemePref)}>
          <ToggleGroupItem value="system" className="px-3"><Monitor /> {t('settings.themeSystem')}</ToggleGroupItem>
          <ToggleGroupItem value="light" className="px-3"><Sun /> {t('settings.themeLight')}</ToggleGroupItem>
          <ToggleGroupItem value="dark" className="px-3"><Moon /> {t('settings.themeDark')}</ToggleGroupItem>
        </ToggleGroup>
      </Field>
      <Field label={t('settings.speedUnit')} hint={t('settings.speedUnitHint')} htmlFor="set-unit">
        <Select value={cfg.speed_unit || 'auto'} onValueChange={v => saveConfig({ speed_unit: v })}>
          <SelectTrigger id="set-unit" className="w-56"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="auto">{t('settings.unitAuto')}</SelectItem>
            <SelectItem value="kmh">km/h</SelectItem>
            <SelectItem value="mph">mph</SelectItem>
            <SelectItem value="ms">m/s</SelectItem>
          </SelectContent>
        </Select>
      </Field>
    </Section>
  );
}

const SOURCE_FOLDERS: { key: keyof AppConfig & string; label: string }[] = [
  { key: 'racebox_path', label: 'RaceBox' },
  { key: 'aim_path', label: 'AIM MyChron' },
  { key: 'motec_path', label: 'MoTeC' },
  { key: 'gpx_path', label: 'GPX' },
  { key: 'vbox_path', label: 'VBOX' },
  { key: 'unipro_path', label: 'Unipro' },
];

function Folders({ cfg }: { cfg: AppConfig }) {
  const { t } = useTranslation();
  const more = SOURCE_FOLDERS.some(f => cfg[f.key]);
  const [showMore, setShowMore] = useState(more);
  const setFolder = async (key: string, v: string, rescan: boolean) => {
    await saveConfig({ [key]: v } as ConfigPatch);
    if (rescan) scanLibrary();
  };
  return (
    <Section id="folders" title={t('settings.folders')} description={t('settings.foldersHint')}>
      <FolderField id="set-tel" label={t('settings.telemetryFolder')} hint={t('settings.telemetryFolderHint')}
        value={cfg.telemetry_path} onChange={v => setFolder('telemetry_path', v, true)} />
      <FolderField id="set-video" label={t('settings.videoFolder')} hint={t('settings.videoFolderHint')}
        value={cfg.video_path} onChange={v => setFolder('video_path', v, true)} />
      <FolderField id="set-export" label={t('settings.exportFolder')} hint={t('settings.exportFolderHint')}
        value={cfg.export_path} onChange={v => setFolder('export_path', v, false)} />
      {showMore ? SOURCE_FOLDERS.map(f => (
        <FolderField key={f.key} id={`set-${f.key}`} label={t('settings.sourceFolder', { source: f.label })}
          hint={f.key === 'racebox_path' ? t('settings.raceboxFolderHint') : undefined}
          value={(cfg[f.key] as string) || ''} onChange={v => setFolder(f.key, v, true)} />
      )) : (
        <div className="px-5 py-2.5">
          <Button variant="ghost" size="sm" className="text-muted-foreground" onClick={() => setShowMore(true)}>
            {t('settings.moreFolders')}
          </Button>
        </div>
      )}
    </Section>
  );
}

function Sync({ cfg }: { cfg: AppConfig }) {
  const { t } = useTranslation();
  return (
    <Section id="sync" title={t('settings.sync')}>
      <Field label={t('settings.autoSync')} hint={t('settings.autoSyncHint')} htmlFor="set-autosync">
        <Switch id="set-autosync" checked={!!cfg.auto_sync_enabled} onCheckedChange={v => saveConfig({ auto_sync_enabled: v })} />
      </Field>
    </Section>
  );
}

const ENCODERS = ['libx264', 'libx265', 'h264_nvenc', 'hevc_nvenc', 'h264_amf', 'h264_qsv', 'h264_videotoolbox'];

function useEncoders() {
  return useQuery({
    queryKey: keys.encoders,
    queryFn: async () => (await api.checkEncoders()) as { version?: string; ffmpeg_path?: string; error?: string; encoders?: { name: string; label: string; available: boolean; detail?: string }[] },
    staleTime: Infinity,
    retry: 0,
  });
}

function ExportSettings({ cfg }: { cfg: AppConfig }) {
  const { t } = useTranslation();
  const enc = useEncoders();
  const avail = new Map((enc.data?.encoders || []).map(e => [e.name, e]));
  const [crf, setCrf] = useState(cfg.crf ?? 18);
  useEffect(() => { setCrf(cfg.crf ?? 18); }, [cfg.crf]);
  const [mbps, setMbps] = useState(cfg.bitrate_kbps ? String(cfg.bitrate_kbps / 1000) : '');
  useEffect(() => { setMbps(cfg.bitrate_kbps ? String(cfg.bitrate_kbps / 1000) : ''); }, [cfg.bitrate_kbps]);
  const current = cfg.encoder || 'libx264';
  const curInfo = avail.get(current);

  return (
    <Section id="export" title={t('settings.export')} description={t('settings.exportHint')}>
      <Field
        label={t('settings.encoder')}
        htmlFor="set-enc"
        hint={enc.isLoading ? t('settings.encoderChecking')
          : enc.data?.error ? enc.data.error
            : curInfo && !curInfo.available ? t('settings.encoderFallback') : t('settings.encoderHint')}
      >
        <Select value={current} onValueChange={v => saveConfig({ encoder: v })}>
          <SelectTrigger id="set-enc" className="w-80"><SelectValue /></SelectTrigger>
          <SelectContent>
            {ENCODERS.map(e => {
              const info = avail.get(e);
              return (
                <SelectItem key={e} value={e}>
                  <span>{t(`settings.encoders.${e}`)}</span>
                  {info && !info.available && <span className="text-xs text-muted-foreground">· {t('settings.unavailable')}</span>}
                </SelectItem>
              );
            })}
          </SelectContent>
        </Select>
        <Button variant="ghost" size="icon-sm" title={t('settings.recheck')} aria-label={t('settings.recheck')} disabled={enc.isFetching} onClick={() => enc.refetch()}>
          <RefreshCw className={cn(enc.isFetching && 'animate-spin')} />
        </Button>
      </Field>
      <Field label={t('settings.quality')} hint={t('settings.qualityHint')} htmlFor="set-crf">
        <div className="flex w-80 flex-col gap-1">
          <Slider id="set-crf" min={12} max={32} step={1} value={[crf]} disabled={!!cfg.bitrate_kbps}
            onValueChange={([v]) => setCrf(v)} onValueCommit={([v]) => saveConfig({ crf: v })} aria-label={t('settings.quality')} />
          <div className="flex justify-between text-2xs text-muted-foreground">
            <span>{t('settings.qualityBest')}</span>
            <span className="tabular">CRF {crf}{crf === 18 ? ` · ${t('settings.default')}` : ''}</span>
            <span>{t('settings.qualitySmall')}</span>
          </div>
        </div>
      </Field>
      <Field label={t('settings.bitrate')} hint={t('settings.bitrateHint')} htmlFor="set-bitrate">
        <Input
          id="set-bitrate"
          className="w-28 text-right tabular"
          inputMode="decimal"
          placeholder={t('settings.auto')}
          value={mbps}
          onChange={e => setMbps(e.target.value)}
          onBlur={() => {
            const v = parseFloat(mbps.replace(',', '.'));
            const kbps = Number.isFinite(v) && v > 0 ? Math.round(Math.min(500, v) * 1000) : 0;
            if (kbps !== (cfg.bitrate_kbps || 0)) saveConfig({ bitrate_kbps: kbps });
            setMbps(kbps ? String(kbps / 1000) : '');
          }}
          onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
        />
        <span className="text-sm text-muted-foreground">Mbit/s</span>
      </Field>
      <Field label={t('settings.outputSize')} htmlFor="set-size">
        <Select value={String(cfg.output_height || 0)} onValueChange={v => saveConfig({ output_height: Number(v) })}>
          <SelectTrigger id="set-size" className="w-56"><SelectValue /></SelectTrigger>
          <SelectContent>
            {[0, 2160, 1440, 1080, 720].map(v => (
              <SelectItem key={v} value={String(v)}>{v ? t(`settings.size.${v}`) : t('settings.asRecorded')}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>
      <Field label={t('settings.frameRate')} htmlFor="set-fps">
        <Select value={String(cfg.output_fps || 0)} onValueChange={v => saveConfig({ output_fps: Number(v) })}>
          <SelectTrigger id="set-fps" className="w-56"><SelectValue /></SelectTrigger>
          <SelectContent>
            {[0, 60, 50, 30, 25].map(v => (
              <SelectItem key={v} value={String(v)}>{v ? `${v} fps` : t('settings.asRecorded')}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>
    </Section>
  );
}

function Sources() {
  const { t } = useTranslation();
  const rb = useActivity(s => s.items.racebox);
  const aimAct = useActivity(s => s.items.aimDll);
  const aim = useQuery({ queryKey: keys.aimDll, queryFn: api.aimDllStatus as () => Promise<Record<string, unknown>> });
  const [login, setLogin] = useState<{ busy: boolean; ok?: boolean; msg?: string }>({ busy: false });
  const [showLog, setShowLog] = useState(false);
  const logRef = useRef<HTMLPreElement>(null);
  useEffect(() => { if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight; }, [rb.log.length, showLog]);
  const a = aim.data || {};
  const xrkOk = !!(a.found || a.libxrk_available);

  return (
    <Section id="sources" title={t('settings.sources')}>
      <Field label={t('settings.racebox')} hint={t('settings.raceboxHint')} wide>
        <div className="flex w-full flex-col gap-2.5">
          <div className="flex flex-wrap items-center gap-2">
            {rb.running ? (
              <Button variant="outline" size="sm" onClick={() => api.cancelRaceboxDownload()}><Square /> {t('settings.raceboxCancel')}</Button>
            ) : (
              <Button size="sm" onClick={() => { setShowLog(true); api.downloadRaceboxSessions().catch(e => toast.error(String(e))); }}>
                <CloudDownload /> {t('settings.raceboxDownload')}
              </Button>
            )}
            <Button
              variant="outline"
              size="sm"
              disabled={login.busy || rb.running}
              onClick={async () => {
                setLogin({ busy: true });
                const r = await api.raceboxLogin().catch(e => ({ ok: false, error: String(e) }));
                setLogin({ busy: false, ok: r.ok, msg: r.ok ? t('settings.raceboxLoggedIn') : r.error || t('settings.raceboxNotLoggedIn') });
              }}
            >
              {login.busy && <Loader2 className="animate-spin" />} {t('settings.raceboxCheck')}
            </Button>
            {login.msg && (
              <span className={cn('flex items-center gap-1 text-xs', login.ok ? 'text-success' : 'text-warning')}>
                {login.ok ? <CircleCheck className="size-3.5" /> : <Info className="size-3.5" />}{login.msg}
              </span>
            )}
          </div>
          {rb.running && (
            <div className="flex flex-col gap-1">
              <Progress value={(rb.progress ?? 0) * 100} />
              <span className="truncate text-xs text-muted-foreground">{rb.message}</span>
            </div>
          )}
          {!rb.running && rb.result && (
            <span className={cn('flex items-center gap-1 text-xs', rb.result.ok ? 'text-success' : 'text-destructive')}>
              {rb.result.ok ? <CircleCheck className="size-3.5" /> : <CircleX className="size-3.5" />}{rb.result.message}
            </span>
          )}
          {rb.log.length > 0 && (
            <>
              <Button variant="ghost" size="xs" className="self-start text-muted-foreground" onClick={() => setShowLog(!showLog)}>
                {showLog ? t('export.hideLog') : t('export.showLog', { count: rb.log.length })}
              </Button>
              {showLog && (
                <pre ref={logRef} className="max-h-48 overflow-auto rounded-md bg-muted px-2.5 py-2 font-mono text-[11px] leading-relaxed whitespace-pre-wrap">
                  {rb.log.join('\n')}
                </pre>
              )}
            </>
          )}
        </div>
      </Field>
      <Field
        label={t('settings.aim')}
        hint={aim.isLoading ? t('common.loading') : a.found ? t('settings.aimDll')
          : a.libxrk_available ? t('settings.aimLibxrk') : a.is_windows ? t('settings.aimMissingWin') : t('settings.aimMissing')}
      >
        {xrkOk ? (
          <span className="flex items-center gap-1.5 text-sm text-success"><CircleCheck className="size-4" /> {t('settings.aimReady')}</span>
        ) : a.is_windows ? (
          <div className="flex min-w-0 flex-1 flex-col gap-1.5">
            <Button size="sm" variant="outline" className="self-start" disabled={aimAct.running} onClick={() => api.downloadAimDll()}>
              {aimAct.running ? <Loader2 className="animate-spin" /> : <Download />} {t('settings.aimDownload')}
            </Button>
            {aimAct.running && <Progress value={(aimAct.progress ?? 0) * 100} className="max-w-80" />}
            {aimAct.message && <span className="text-xs text-muted-foreground">{aimAct.message}</span>}
          </div>
        ) : null}
      </Field>
    </Section>
  );
}

function About({ cfg }: { cfg: AppConfig }) {
  const { t } = useTranslation();
  const about = useAbout().data;
  const enc = useEncoders().data;
  const [check, setCheck] = useState<{ busy: boolean; text?: string; url?: string }>({ busy: false });
  return (
    <Section id="about" title={t('settings.about')}>
      <Field label={t('settings.checkUpdates')} hint={t('settings.checkUpdatesHint')} htmlFor="set-upd">
        <Switch id="set-upd" checked={cfg.check_updates !== false} onCheckedChange={v => saveConfig({ check_updates: v })} />
        <Button
          variant="outline"
          size="sm"
          className="ml-4"
          disabled={check.busy || cfg.check_updates === false}
          onClick={async () => {
            setCheck({ busy: true });
            const u: UpdateInfo = await api.checkForUpdate().catch(() => ({}));
            queryClient.setQueryData(keys.update, u);
            setCheck({
              busy: false,
              text: u.newer ? t('app.updateAvailable', { version: u.latest }) : u.latest ? t('settings.upToDate') : t('settings.updateFailed'),
              url: u.newer ? u.url : undefined,
            });
          }}
        >
          {check.busy && <Loader2 className="animate-spin" />} {t('settings.checkNow')}
        </Button>
        {check.text && (check.url ? (
          <Button variant="link" size="sm" onClick={() => api.openUrl(check.url!)}>{check.text} <ExternalLink /></Button>
        ) : <span className="text-xs text-muted-foreground">{check.text}</span>)}
      </Field>
      <dl className="grid grid-cols-[10rem_minmax(0,1fr)] gap-x-6 gap-y-2 px-5 py-3.5 text-sm">
        <dt className="text-muted-foreground">{t('settings.version')}</dt>
        <dd className="tabular">{about?.version ?? '…'}</dd>
        <dt className="text-muted-foreground">FFmpeg</dt>
        <dd className="truncate" title={enc?.ffmpeg_path}>{enc?.error ? <span className="text-destructive">{enc.error}</span> : enc?.version ?? '…'}</dd>
        <dt className="text-muted-foreground">Python</dt>
        <dd className="tabular">{about?.python ?? '…'}</dd>
        <dt className="text-muted-foreground">{t('settings.configFile')}</dt>
        <dd className="truncate font-mono text-xs leading-5" title={about?.config}>{about?.config ?? '…'}</dd>
      </dl>
    </Section>
  );
}

export function SettingsPage() {
  const { t } = useTranslation();
  const cfg = useConfig().data;
  const scroller = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState<string>('general');

  // The section in view is the one marked in the list.
  useEffect(() => {
    const root = scroller.current;
    if (!root || !cfg) return;
    const io = new IntersectionObserver(entries => {
      const vis = entries.filter(e => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
      if (vis[0]) setActive(vis[0].target.id.replace('settings-', ''));
    }, { root, rootMargin: '0px 0px -70% 0px' });
    root.querySelectorAll('section[id^=settings-]').forEach(s => io.observe(s));
    return () => io.disconnect();
  }, [cfg]);

  return (
    <Page header={<PageHeader icon={SettingsIcon} title={t('pages.settings.title')} subtitle={t('pages.settings.subtitle')} />} className="flex min-h-0 gap-6 px-6 pt-4">
      <nav className="hidden w-44 shrink-0 flex-col gap-0.5 md:flex" aria-label={t('pages.settings.title')}>
        {SECTIONS.map(s => (
          <button
            key={s}
            type="button"
            onClick={() => {
              setActive(s);
              document.getElementById(`settings-${s}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
            }}
            className={cn('rounded-md px-3 py-1.5 text-left text-sm', active === s ? 'bg-accent font-medium text-foreground' : 'text-muted-foreground hover:bg-accent/60')}
          >
            {t(`settings.${s}`)}
          </button>
        ))}
      </nav>
      <div ref={scroller} className="min-w-0 flex-1 overflow-y-auto pb-16">
        {cfg ? (
          <div className="flex max-w-4xl flex-col gap-5">
            <General cfg={cfg} />
            <Folders cfg={cfg} />
            <Sync cfg={cfg} />
            <ExportSettings cfg={cfg} />
            <Sources />
            <About cfg={cfg} />
          </div>
        ) : <Loader2 className="size-5 animate-spin text-muted-foreground" />}
      </div>
    </Page>
  );
}
