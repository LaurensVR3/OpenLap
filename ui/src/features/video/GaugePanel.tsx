/**
 * The overlay's gauges: the list (select, show/hide, draw order), adding
 * one, and the selected gauge's settings (type, channel, position, and
 * what its type has of its own). Ported from the 0.x editor's sidebar and
 * editor_props.js.
 */
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Activity, ArrowDown, ArrowUp, ChartBar, ChartLine, ChartSpline, Copy, Crosshair, Diff, Ellipsis, Eye, EyeOff,
  FolderOpen, Gauge, GitCompareArrows, Hash, Image, Info, ListOrdered, Loader2, Map, Plus, Rows3, Timer, Trash2,
  Video, X, ZoomIn, type LucideIcon,
} from 'lucide-react';
import { api } from '@/backend/api';
import type { ChannelInfo, GaugeConfig } from '@/backend/types';
import { DATA_CHANNELS, GAUGE_TYPES, gaugeTypeBucket, type GaugeBucket } from '@/engine/gauge_types';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import {
  Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectSeparator, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import { Slider } from '@/components/ui/slider';
import { Switch } from '@/components/ui/switch';
import { useViewPref } from '@/stores/prefs';
import { cn } from '@/lib/utils';
import { typeDefaults, useEditor } from './editor';

export const GAUGE_ICONS: Record<string, LucideIcon> = {
  Dial: Gauge, Bar: ChartBar, Numeric: Hash, Line: ChartLine, Compare: GitCompareArrows, Delta: Diff,
  Lean: Activity, Splits: ListOrdered, 'Sector Bar': Rows3, 'Multi-Line': ChartSpline, Info, Scoreboard: Timer,
  Image, Circuit: Map, Zoomed: ZoomIn, Progress: Rows3, Video, 'G-Meter': Crosshair,
};

const BUCKETS: GaugeBucket[] = ['single', 'multi', 'none'];
const INFO_FIELDS = ['track', 'datetime', 'vehicle', 'session', 'weather', 'wind'] as const;
const LAP_ROWS = ['lap', 'best', 'current', 'delta'] as const;
export const IMAGE_FILTER = ['Image Files (*.png *.jpg *.jpeg *.webp *.bmp)'];

function useLabels(channels: ChannelInfo[]) {
  const { t } = useTranslation();
  return useMemo(() => {
    const typeLabel = (type: string) => {
      const k = GAUGE_TYPES.find(x => x.value === type);
      return k ? t(`gaugeTypes.${type}`, { defaultValue: k.label }) : type;
    };
    const channelLabel = (ch: string | undefined) => {
      if (!ch) return '';
      const fixed = DATA_CHANNELS.find(c => c.value === ch);
      if (fixed) return t(`channels.${ch}`, { defaultValue: fixed.label });
      return channels.find(c => c.key === ch)?.label || ch;
    };
    const sub = (g: GaugeConfig) => {
      const b = gaugeTypeBucket(g.type);
      if (g.type === 'G-Meter') return t('editor.sub.gmeter');
      if (b === 'single') return channelLabel(g.channel);
      if (b === 'multi') return t('editor.sub.channels', { count: ((g.multi_channels as string[]) || []).length });
      if (g.type === 'Video') return g.video_source === 'reference' ? t('editor.video.reference') : t('editor.video.camera');
      if (g.type === 'Image') return (g.image_path as string)?.split(/[\\/]/).pop() || t('editor.image.none');
      return '';
    };
    return { typeLabel, channelLabel, sub };
  }, [t, channels]);
}

// ── Adding a gauge ───────────────────────────────────────────────────────────
export function AddGaugeMenu({ align = 'end', className }: { align?: 'start' | 'end'; className?: string }) {
  const { t } = useTranslation();
  const add = useEditor(s => s.addGauge);
  const { typeLabel } = useLabels([]);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button size="sm" className={className}><Plus /> {t('editor.addGauge')}</Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align={align} className="max-h-[70vh] w-60 overflow-y-auto">
        {BUCKETS.map((b, bi) => (
          <div key={b}>
            {bi > 0 && <DropdownMenuSeparator />}
            <DropdownMenuLabel className="text-xs text-muted-foreground">{t(`editor.bucket.${b}`)}</DropdownMenuLabel>
            {GAUGE_TYPES.filter(x => x.bucket === b).map(x => {
              const Icon = GAUGE_ICONS[x.value] || Gauge;
              return (
                <DropdownMenuItem key={x.value} className="py-1" onSelect={() => add(x.value)}>
                  <Icon /> {typeLabel(x.value)}
                </DropdownMenuItem>
              );
            })}
          </div>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

// ── The list ─────────────────────────────────────────────────────────────────
export function GaugeList({ channels }: { channels: ChannelInfo[] }) {
  const { t } = useTranslation();
  const gauges = useEditor(s => s.layout.gauges);
  const selected = useEditor(s => s.selected);
  const select = useEditor(s => s.select);
  const changeGauge = useEditor(s => s.changeGauge);
  const duplicate = useEditor(s => s.duplicate);
  const remove = useEditor(s => s.remove);
  const reorder = useEditor(s => s.reorder);
  const { typeLabel, sub } = useLabels(channels);

  if (!gauges.length) {
    return (
      <div className="flex flex-col items-center gap-3 px-4 py-8 text-center">
        <Gauge className="size-6 text-muted-foreground" />
        <p className="text-sm text-muted-foreground">{t('editor.empty')}</p>
        <AddGaugeMenu align="start" />
      </div>
    );
  }
  // Listed top first: the last gauge is drawn on top.
  const order = gauges.map((_, i) => i).reverse();
  return (
    <ul className="py-1" aria-label={t('editor.gauges')}>
      {order.map(i => {
        const g = gauges[i];
        const Icon = GAUGE_ICONS[g.type] || Gauge;
        const hidden = g.visible === false;
        return (
          <li
            key={i}
            className={cn(
              'group mx-1 flex h-10 cursor-default items-center gap-2.5 rounded-md px-2 text-sm',
              i === selected ? 'bg-primary/15' : 'hover:bg-accent',
            )}
            onClick={() => select(i)}
          >
            <Icon className={cn('size-4 shrink-0', i === selected ? 'text-brand-text' : 'text-muted-foreground', hidden && 'opacity-40')} />
            <div className={cn('min-w-0 flex-1 leading-tight', hidden && 'opacity-50')}>
              <div className="truncate font-medium">{typeLabel(g.type)}</div>
              <div className="truncate text-xs text-muted-foreground">{sub(g)}</div>
            </div>
            <Button
              variant="ghost"
              size="icon-xs"
              className={cn('text-muted-foreground', !hidden && 'opacity-0 group-hover:opacity-100 focus-visible:opacity-100')}
              title={hidden ? t('editor.show') : t('editor.hide')}
              aria-label={hidden ? t('editor.show') : t('editor.hide')}
              onClick={e => { e.stopPropagation(); changeGauge(i, x => { x.visible = hidden; }); }}
            >
              {hidden ? <EyeOff /> : <Eye />}
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  className="text-muted-foreground opacity-0 group-hover:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100"
                  aria-label={t('editor.more')}
                  onClick={e => e.stopPropagation()}
                >
                  <Ellipsis />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" onClick={e => e.stopPropagation()}>
                <DropdownMenuItem onSelect={() => duplicate(i)}><Copy /> {t('editor.duplicate')}</DropdownMenuItem>
                <DropdownMenuItem disabled={i === gauges.length - 1} onSelect={() => reorder(i, i + 1)}>
                  <ArrowUp /> {t('editor.forward')}
                </DropdownMenuItem>
                <DropdownMenuItem disabled={i === 0} onSelect={() => reorder(i, i - 1)}>
                  <ArrowDown /> {t('editor.backward')}
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem variant="destructive" onSelect={() => remove(i)}><Trash2 /> {t('editor.remove')}</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </li>
        );
      })}
    </ul>
  );
}

// ── Settings of the selected gauge ───────────────────────────────────────────
/** A number field that applies on Enter or when it loses focus. */
function NumField({ value, onCommit, min, max, step = 1, suffix, label, className }: {
  value: number;
  onCommit: (v: number) => void;
  min?: number;
  max?: number;
  step?: number;
  suffix?: string;
  label: string;
  className?: string;
}) {
  const [text, setText] = useState(String(value));
  useEffect(() => { setText(String(value)); }, [value]);
  const commit = () => {
    const v = parseFloat(text.replace(',', '.'));
    if (!Number.isFinite(v)) { setText(String(value)); return; }
    const c = Math.min(max ?? Infinity, Math.max(min ?? -Infinity, v));
    setText(String(c));
    if (c !== value) onCommit(c);
  };
  return (
    <label className={cn('flex h-8 items-center gap-1.5 rounded-md border bg-transparent px-2 text-sm shadow-xs focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/50 dark:bg-input/30', className)}>
      <span className="w-3 shrink-0 text-xs text-muted-foreground">{label}</span>
      <input
        className="min-w-0 flex-1 bg-transparent text-right tabular outline-none"
        inputMode="decimal"
        value={text}
        step={step}
        aria-label={label}
        onChange={e => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={e => {
          if (e.key === 'Enter') commit();
          if (e.key === 'Escape') setText(String(value));
          if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
            e.preventDefault();
            const d = (e.key === 'ArrowUp' ? 1 : -1) * step * (e.shiftKey ? 10 : 1);
            const v = Math.min(max ?? Infinity, Math.max(min ?? -Infinity, +(value + d).toFixed(3)));
            onCommit(v);
          }
        }}
      />
      {suffix && <span className="shrink-0 text-xs text-muted-foreground">{suffix}</span>}
    </label>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-2.5 border-t px-3 py-3 first:border-t-0">
      <h4 className="text-2xs font-medium tracking-wide text-muted-foreground uppercase">{title}</h4>
      {children}
    </section>
  );
}

function Row({ label, children, htmlFor }: { label: string; children: React.ReactNode; htmlFor?: string }) {
  return (
    <div className="flex min-h-8 items-center gap-3">
      <Label htmlFor={htmlFor} className="w-24 shrink-0 text-xs font-normal text-muted-foreground">{label}</Label>
      <div className="flex min-w-0 flex-1 items-center gap-2">{children}</div>
    </div>
  );
}

function ChannelSelect({ value, onChange, channels, showAll, id }: {
  value: string | undefined;
  onChange: (v: string) => void;
  channels: ChannelInfo[];
  showAll: boolean;
  id?: string;
}) {
  const { t } = useTranslation();
  const { channelLabel } = useLabels(channels);
  const fixed = new Set(DATA_CHANNELS.map(c => c.value));
  const extra = channels
    .filter(c => !fixed.has(c.key) && (showAll || !c.noisy || c.key === value))
    .sort((a, b) => a.label.localeCompare(b.label));
  const unknown = value && !fixed.has(value) && !channels.some(c => c.key === value);
  return (
    <Select value={value || ''} onValueChange={onChange}>
      <SelectTrigger id={id} size="sm" className="w-full min-w-0"><SelectValue placeholder={t('editor.pickChannel')} /></SelectTrigger>
      <SelectContent className="max-h-[60vh]">
        <SelectGroup>
          <SelectLabel>{t('editor.channelsStandard')}</SelectLabel>
          {DATA_CHANNELS.map(c => <SelectItem key={c.value} value={c.value}>{channelLabel(c.value)}</SelectItem>)}
        </SelectGroup>
        {extra.length > 0 && (
          <>
            <SelectSeparator />
            <SelectGroup>
              <SelectLabel>{t('editor.channelsSession')}</SelectLabel>
              {extra.map(c => (
                <SelectItem key={c.key} value={c.key}>
                  {c.label}{c.unit ? <span className="text-muted-foreground"> · {c.unit}</span> : null}
                </SelectItem>
              ))}
            </SelectGroup>
          </>
        )}
        {unknown && <SelectItem value={value!}>{value}</SelectItem>}
      </SelectContent>
    </Select>
  );
}

export function GaugeProps({ channels, csv, onTrackMapChanged }: {
  channels: ChannelInfo[];
  csv: string | null;
  onTrackMapChanged: () => void;
}) {
  const { t } = useTranslation();
  const idx = useEditor(s => s.selected);
  const g = useEditor(s => (s.selected != null ? s.layout.gauges[s.selected] : undefined));
  const changeGauge = useEditor(s => s.changeGauge);
  const duplicate = useEditor(s => s.duplicate);
  const remove = useEditor(s => s.remove);
  const [showAll, setShowAll] = useViewPref<boolean>('editor.showAllChannels', false);
  const { typeLabel } = useLabels(channels);

  if (idx == null || !g) {
    return (
      <div className="px-4 py-6 text-center text-sm text-muted-foreground">
        {t('editor.selectHint')}
        <div className="mt-3 text-xs">{t('editor.keysHint')}</div>
      </div>
    );
  }
  const set = (fn: (x: GaugeConfig) => void, key?: string) => changeGauge(idx, fn, key);
  const bucket = gaugeTypeBucket(g.type);
  const pct = (v: number) => +(v * 100).toFixed(1);

  return (
    <div className="flex flex-col">
      <Section title={t('editor.gauge')}>
        <Row label={t('editor.type')} htmlFor="gp-type">
          <Select
            value={g.type}
            onValueChange={type => set(x => {
              x.type = type;
              const b = gaugeTypeBucket(type);
              if (b === 'single' && type !== 'G-Meter') x.channel = x.channel || 'speed';
              else delete x.channel;
              for (const [k, v] of Object.entries(typeDefaults(type))) if (x[k] === undefined) x[k] = v;
            })}
          >
            <SelectTrigger id="gp-type" size="sm" className="w-full min-w-0"><SelectValue /></SelectTrigger>
            <SelectContent className="max-h-[60vh]">
              {BUCKETS.map((b, bi) => (
                <SelectGroup key={b}>
                  {bi > 0 && <SelectSeparator />}
                  <SelectLabel>{t(`editor.bucket.${b}`)}</SelectLabel>
                  {GAUGE_TYPES.filter(x => x.bucket === b).map(x => (
                    <SelectItem key={x.value} value={x.value}>{typeLabel(x.value)}</SelectItem>
                  ))}
                </SelectGroup>
              ))}
            </SelectContent>
          </Select>
        </Row>
        {bucket === 'single' && g.type !== 'G-Meter' && (
          <>
            <Row label={t('editor.channel')} htmlFor="gp-channel">
              <ChannelSelect id="gp-channel" value={g.channel} channels={channels} showAll={showAll} onChange={v => set(x => { x.channel = v; })} />
            </Row>
            <Row label="" htmlFor="gp-showall">
              <Switch id="gp-showall" size="sm" checked={showAll} onCheckedChange={setShowAll} />
              <Label htmlFor="gp-showall" className="text-xs font-normal text-muted-foreground">{t('editor.showAllChannels')}</Label>
            </Row>
          </>
        )}
        <Row label={t('editor.visible')} htmlFor="gp-visible">
          <Switch id="gp-visible" checked={g.visible !== false} onCheckedChange={v => set(x => { x.visible = v; })} />
        </Row>
      </Section>

      <Section title={t('editor.position')}>
        <div className="grid grid-cols-2 gap-2">
          <NumField label="X" suffix="%" step={0.5} min={0} max={100} value={pct(g.x)} onCommit={v => set(x => { x.x = Math.min(1 - x.w, v / 100); }, 'num-x')} />
          <NumField label="Y" suffix="%" step={0.5} min={0} max={100} value={pct(g.y)} onCommit={v => set(x => { x.y = Math.min(1 - x.h, v / 100); }, 'num-y')} />
          <NumField label="W" suffix="%" step={0.5} min={3} max={100} value={pct(g.w)} onCommit={v => set(x => { x.w = Math.min(1 - x.x, v / 100); }, 'num-w')} />
          <NumField label="H" suffix="%" step={0.5} min={3} max={100} value={pct(g.h)} onCommit={v => set(x => { x.h = Math.min(1 - x.y, v / 100); }, 'num-h')} />
        </div>
      </Section>

      <TypeProps g={g} set={set} channels={channels} showAll={showAll} csv={csv} onTrackMapChanged={onTrackMapChanged} />

      <div className="flex gap-2 border-t px-3 py-3">
        <Button size="sm" variant="outline" className="flex-1" onClick={() => duplicate(idx)} title="Ctrl+D">
          <Copy /> {t('editor.duplicate')}
        </Button>
        <Button size="sm" variant="outline" className="flex-1 text-destructive hover:text-destructive" onClick={() => remove(idx)} title="Delete">
          <Trash2 /> {t('editor.remove')}
        </Button>
      </div>
    </div>
  );
}

function TypeProps({ g, set, channels, showAll, csv, onTrackMapChanged }: {
  g: GaugeConfig;
  set: (fn: (x: GaugeConfig) => void, key?: string) => void;
  channels: ChannelInfo[];
  showAll: boolean;
  csv: string | null;
  onTrackMapChanged: () => void;
}) {
  const { t } = useTranslation();
  const { channelLabel } = useLabels(channels);

  if (g.type === 'Video') {
    const src = (g.video_source as string) || 'camera';
    return (
      <Section title={t('editor.video.title')}>
        <Select value={src} onValueChange={v => set(x => { x.video_source = v; })}>
          <SelectTrigger size="sm" className="w-full"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="camera">{t('editor.video.camera')}</SelectItem>
            <SelectItem value="reference">{t('editor.video.reference')}</SelectItem>
          </SelectContent>
        </Select>
        <p className="text-xs text-muted-foreground">{t(src === 'reference' ? 'editor.video.referenceHint' : 'editor.video.cameraHint')}</p>
      </Section>
    );
  }

  if (g.type === 'Info') {
    const sel = (g.selected_fields as string[]) || ['track', 'datetime', 'vehicle', 'weather', 'wind'];
    const ov = (g.info_overrides as Record<string, string>) || {};
    return (
      <Section title={t('editor.info.title')}>
        <p className="-mt-1 text-xs text-muted-foreground">{t('editor.info.hint')}</p>
        {INFO_FIELDS.map(f => (
          <div key={f} className="flex items-center gap-2">
            <Checkbox
              id={`gp-info-${f}`}
              checked={sel.includes(f)}
              onCheckedChange={v => set(x => {
                const cur = (x.selected_fields as string[]) || sel;
                x.selected_fields = v ? INFO_FIELDS.filter(k => k === f || cur.includes(k)) : cur.filter(k => k !== f);
              })}
            />
            <Label htmlFor={`gp-info-${f}`} className="w-20 shrink-0 text-xs font-normal">{t(`editor.info.${f}`)}</Label>
            <Input
              key={`${f}:${ov[f] || ''}`}
              className="h-8 min-w-0 flex-1 text-xs"
              placeholder={t('editor.info.fromSession')}
              defaultValue={ov[f] || ''}
              aria-label={t('editor.info.override', { field: t(`editor.info.${f}`) })}
              onBlur={e => {
                const v = e.target.value.trim();
                if (v === (ov[f] || '')) return;
                set(x => {
                  const o = { ...((x.info_overrides as Record<string, string>) || {}) };
                  if (v) o[f] = v; else delete o[f];
                  x.info_overrides = o;
                });
              }}
              onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
            />
          </div>
        ))}
      </Section>
    );
  }

  if (g.type === 'Scoreboard') {
    const sel = (g.selected_fields as string[]) || ['lap', 'best', 'current', 'delta'];
    return (
      <Section title={t('editor.lapInfo.title')}>
        {LAP_ROWS.map(f => (
          <div key={f} className="flex items-center gap-2">
            <Checkbox
              id={`gp-row-${f}`}
              checked={sel.includes(f)}
              onCheckedChange={v => set(x => {
                const cur = (x.selected_fields as string[]) || sel;
                x.selected_fields = v ? LAP_ROWS.filter(k => k === f || cur.includes(k)) : cur.filter(k => k !== f);
              })}
            />
            <Label htmlFor={`gp-row-${f}`} className="text-xs font-normal">{t(`editor.lapInfo.${f}`)}</Label>
          </div>
        ))}
      </Section>
    );
  }

  if (g.type === 'Image') {
    const path = (g.image_path as string) || '';
    const opacity = Math.round(((g.opacity as number) ?? 1) * 100);
    return (
      <Section title={t('editor.image.title')}>
        <div className="flex gap-2">
          <Input
            key={path}
            className="h-8 min-w-0 flex-1 font-mono text-xs"
            defaultValue={path}
            placeholder={t('editor.image.placeholder')}
            aria-label={t('editor.image.file')}
            onBlur={e => { const v = e.target.value.trim(); if (v !== path) set(x => { x.image_path = v; }); }}
            onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
          />
          <Button
            size="sm"
            variant="outline"
            onClick={async () => {
              const p = await api.openFileDialog(IMAGE_FILTER, path).catch(() => null);
              if (p) set(x => { x.image_path = p; });
            }}
          >
            <FolderOpen /> {t('common.browse')}
          </Button>
        </div>
        <Row label={t('editor.image.opacity')}>
          <Slider
            value={[opacity]}
            min={0}
            max={100}
            step={1}
            className="flex-1"
            aria-label={t('editor.image.opacity')}
            onValueChange={([v]) => set(x => { x.opacity = v / 100; }, 'opacity')}
          />
          <span className="w-9 text-right text-xs tabular">{opacity}%</span>
        </Row>
        <Row label={t('editor.image.fit')}>
          <Select value={(g.fit as string) || 'contain'} onValueChange={v => set(x => { x.fit = v; })}>
            <SelectTrigger size="sm" className="w-full"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="contain">{t('editor.image.contain')}</SelectItem>
              <SelectItem value="cover">{t('editor.image.cover')}</SelectItem>
              <SelectItem value="stretch">{t('editor.image.stretch')}</SelectItem>
            </SelectContent>
          </Select>
        </Row>
        <p className="text-xs text-muted-foreground">{t('editor.image.hint')}</p>
      </Section>
    );
  }

  if (g.type === 'Circuit' || g.type === 'Zoomed') {
    return (
      <Section title={t('editor.map.title')}>
        <Row label={t('editor.map.outline')} htmlFor="gp-osm">
          <Switch id="gp-osm" checked={g.track_map_enabled !== false} onCheckedChange={v => set(x => { x.track_map_enabled = v; })} />
          <OsmPicker csv={csv} onChanged={onTrackMapChanged} />
        </Row>
        {g.type === 'Zoomed' && (
          <>
            <Row label={t('editor.map.radius')}>
              <NumField
                label=""
                className="w-32"
                suffix="m"
                step={10}
                min={10}
                max={5000}
                value={(g.zoom_radius_m as number) ?? 150}
                onCommit={v => set(x => { x.zoom_radius_m = Math.round(v); }, 'radius')}
              />
            </Row>
            <Row label={t('editor.map.showRef')} htmlFor="gp-ref">
              <Switch id="gp-ref" checked={g.show_ref !== false} onCheckedChange={v => set(x => { x.show_ref = v; })} />
            </Row>
          </>
        )}
        <p className="text-xs text-muted-foreground">{t('editor.map.hint')}</p>
      </Section>
    );
  }

  if (g.type === 'Multi-Line') {
    const list = (g.multi_channels as string[]) || [];
    return (
      <Section title={t('editor.multi.title')}>
        {list.length === 0 && <p className="text-xs text-muted-foreground">{t('editor.multi.none')}</p>}
        <ul className="flex flex-col gap-1">
          {list.map((ch, i) => (
            <li key={ch} className="flex h-8 items-center gap-2 rounded-md border px-2 text-sm">
              <span className="size-2.5 shrink-0 rounded-sm" style={{ background: MULTI_COLOURS[i % MULTI_COLOURS.length] }} />
              <span className="min-w-0 flex-1 truncate">{channelLabel(ch)}</span>
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={t('editor.multi.remove', { channel: channelLabel(ch) })}
                onClick={() => set(x => { x.multi_channels = list.filter(c => c !== ch); })}
              >
                <X />
              </Button>
            </li>
          ))}
        </ul>
        <ChannelSelect
          value=""
          channels={channels}
          showAll={showAll}
          onChange={v => { if (v && !list.includes(v)) set(x => { x.multi_channels = [...list, v]; }); }}
        />
      </Section>
    );
  }
  return null;
}

/** The Multi-Line gauge's line colours (gauges/multiline.js), for the list. */
const MULTI_COLOURS = ['#00d4ff', '#ff6b35', '#a8ff3e', '#ff3ea8', '#ffd700', '#3ea8ff', '#ff3e3e', '#3effd7', '#c084fc', '#fb923c'];

interface OsmCandidate { osm_id: string; name: string; centroid_dist_m: number }

/** Which OpenStreetMap circuit outlines the map gauges (per track). */
function OsmPicker({ csv, onChanged }: { csv: string | null; onChanged: () => void }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<{ candidates: OsmCandidate[]; selected_osm_id: string; auto_osm_id: string; track_key: string } | null>(null);
  const [err, setErr] = useState('');
  useEffect(() => {
    if (!open || !csv) return;
    setData(null);
    setErr('');
    api.getTrackMapCandidates(csv)
      .then(r => setData(r as unknown as NonNullable<typeof data>))
      .catch(e => setErr(String(e?.message || e)));
  }, [open, csv]);
  const choose = async (id: string) => {
    if (!data) return;
    await api.setTrackMapSelection(data.track_key, id).catch(() => {});
    setOpen(false);
    onChanged();
  };
  const current = data ? data.selected_osm_id || data.auto_osm_id : '';
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button size="sm" variant="outline" className="ml-auto" disabled={!csv} title={!csv ? t('editor.map.needSession') : undefined}>
          {t('editor.map.choose')}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80 p-1">
        <div className="px-2 py-1.5 text-xs text-muted-foreground">{t('editor.map.pickHint')}</div>
        {!data && !err && <div className="flex justify-center p-4"><Loader2 className="size-4 animate-spin text-muted-foreground" /></div>}
        {err && <div className="p-2 text-xs text-destructive">{err}</div>}
        {data && !data.candidates.length && <div className="p-2 text-xs text-muted-foreground">{t('editor.map.noneFound')}</div>}
        {data && data.selected_osm_id && (
          <button type="button" className="flex w-full items-center rounded-sm px-2 py-1.5 text-left text-sm hover:bg-accent" onClick={() => choose('')}>
            {t('editor.map.auto')}
          </button>
        )}
        {data?.candidates.map(c => (
          <button
            type="button"
            key={c.osm_id}
            className={cn('flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-sm hover:bg-accent', c.osm_id === current && 'bg-primary/15')}
            onClick={() => choose(c.osm_id)}
          >
            <span className="min-w-0 flex-1 truncate">{c.name}</span>
            {c.osm_id === data.auto_osm_id && !data.selected_osm_id && (
              <span className="rounded-sm bg-info-soft px-1 text-2xs text-info">{t('editor.map.autoTag')}</span>
            )}
            <span className="text-xs text-muted-foreground tabular">{(c.centroid_dist_m / 1000).toFixed(1)} km</span>
          </button>
        ))}
      </PopoverContent>
    </Popover>
  );
}
