/**
 * Development-only: every building block of the design system in the
 * current theme, to review colours, type and controls before pages use them.
 * Ctrl+K → "Open the design system".
 */
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Flag, Gauge, Palette, Timer, Trophy, Upload } from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Kbd } from '@/components/ui/kbd';
import { Label } from '@/components/ui/label';
import { Progress } from '@/components/ui/progress';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Slider } from '@/components/ui/slider';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { StatTile } from '@/components/common/StatTile';
import { SyncBadge, type SyncState } from '@/components/common/SyncBadge';
import { Page, PageHeader } from '@/components/shell/PageHeader';
import { usePrefs, type ThemePref } from '@/stores/prefs';
import { fmtDelta, fmtLapTime } from '@/lib/format';

const SWATCHES = [
  'background', 'card', 'popover', 'muted', 'accent', 'border', 'primary', 'brand-text',
  'success', 'warning', 'info', 'destructive', 'sector-best', 'sector-pb', 'sector-slow',
  'chart-1', 'chart-2', 'chart-3', 'chart-4', 'chart-5', 'chart-6',
];

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="rounded-xl border bg-card p-5">
      <h2 className="mb-4 text-sm font-semibold">{title}</h2>
      {children}
    </section>
  );
}

export function DesignGallery() {
  const { t } = useTranslation();
  const theme = usePrefs(s => s.theme);
  const setTheme = usePrefs(s => s.setTheme);
  const [progress, setProgress] = useState(42);
  return (
    <Page
      header={
        <PageHeader
          icon={Palette}
          title={t('pages.design.title')}
          subtitle={t('pages.design.subtitle')}
          actions={
            <ToggleGroup type="single" variant="outline" size="sm" value={theme}
              onValueChange={v => v && setTheme(v as ThemePref)}>
              <ToggleGroupItem value="system">{t('theme.system')}</ToggleGroupItem>
              <ToggleGroupItem value="light">{t('theme.light')}</ToggleGroupItem>
              <ToggleGroupItem value="dark">{t('theme.dark')}</ToggleGroupItem>
            </ToggleGroup>
          }
        />
      }
      className="overflow-auto px-6 py-5"
    >
      <div className="grid max-w-6xl grid-cols-2 gap-4">
        <Section title="Colour tokens">
          <div className="grid grid-cols-7 gap-2">
            {SWATCHES.map(s => (
              <div key={s} className="flex flex-col gap-1">
                <div className="h-9 rounded-md border" style={{ background: `var(--${s})` }} />
                <span className="truncate text-2xs text-muted-foreground">{s}</span>
              </div>
            ))}
          </div>
        </Section>

        <Section title="Type">
          <div className="space-y-1.5">
            <div className="text-2xl font-semibold tracking-tight">Genk · 22 Nov 2026</div>
            <div className="text-xl font-semibold">Page title, 20 px</div>
            <div className="text-base">Body large, 16 px</div>
            <div>Body, 13 px: the default for the app.</div>
            <div className="text-muted-foreground">Secondary text in muted-foreground.</div>
            <div className="text-2xs tracking-wide text-muted-foreground uppercase">Label, 11 px</div>
            <div className="tabular text-2xl font-semibold">
              {fmtLapTime(60.655)} <span className="text-success">{fmtDelta(-0.413)}</span>{' '}
              <span className="text-destructive">{fmtDelta(0.231)}</span>
            </div>
            <div className="font-mono text-xs text-muted-foreground">mono: export log 12:01:33 frame 2117</div>
          </div>
        </Section>

        <Section title="Buttons">
          <div className="flex flex-wrap items-center gap-2">
            <Button><Upload />Start export</Button>
            <Button variant="secondary">Secondary</Button>
            <Button variant="outline">Outline</Button>
            <Button variant="ghost">Ghost</Button>
            <Button variant="destructive">Remove</Button>
            <Button size="sm">Small</Button>
            <Button size="icon" variant="outline" aria-label="Flag"><Flag /></Button>
            <Button disabled>Disabled</Button>
          </div>
        </Section>

        <Section title="Inputs">
          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <Label htmlFor="g-track">Track name</Label>
              <Input id="g-track" defaultValue="Karting de Fagnes" />
            </div>
            <div className="space-y-1.5">
              <Label>Encoder</Label>
              <Select defaultValue="h264_nvenc">
                <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="libx264">H.264 (software)</SelectItem>
                  <SelectItem value="h264_nvenc">H.264 (NVIDIA)</SelectItem>
                  <SelectItem value="prores">ProRes 4444</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <label className="flex items-center justify-between gap-3">
              <span>Auto-sync after scan</span>
              <Switch defaultChecked />
            </label>
            <label className="flex items-center gap-2">
              <Checkbox defaultChecked />
              <span>Show reference lap</span>
            </label>
            <div className="col-span-2 space-y-2">
              <Label>Padding: {progress} %</Label>
              <Slider value={[progress]} onValueChange={v => setProgress(v[0])} max={100} />
              <Progress value={progress} />
            </div>
          </div>
        </Section>

        <Section title="Status and data">
          <div className="flex flex-wrap gap-2">
            {(['user', 'auto', 'camera', 'review', 'failed', 'unset', 'novideo'] as SyncState[]).map(s => (
              <SyncBadge key={s} state={s} />
            ))}
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            <Badge>Default</Badge>
            <Badge variant="secondary">Secondary</Badge>
            <Badge variant="outline">Outline</Badge>
            <Badge variant="destructive">Destructive</Badge>
            <span className="inline-flex items-center gap-1.5 text-xs"><span className="size-2 rounded-full bg-sector-best" /> Overall best</span>
            <span className="inline-flex items-center gap-1.5 text-xs"><span className="size-2 rounded-full bg-sector-pb" /> Personal best</span>
            <span className="inline-flex items-center gap-1.5 text-xs"><span className="size-2 rounded-full bg-sector-slow" /> Slower</span>
          </div>
          <div className="mt-5 grid grid-cols-4 gap-4 rounded-lg border bg-background/40 p-4">
            <StatTile icon={Flag} label="Laps" value="12" />
            <StatTile icon={Trophy} label="Best lap" value={fmtLapTime(60.055)} tone="brand" />
            <StatTile icon={Gauge} label="Top speed" value="107 km/h" />
            <StatTile icon={Timer} label="Duration" value="18 min" />
          </div>
        </Section>

        <Section title="Navigation and feedback">
          <Tabs defaultValue="sessions">
            <TabsList variant="line">
              <TabsTrigger value="sessions">Sessions</TabsTrigger>
              <TabsTrigger value="tracks">Tracks</TabsTrigger>
              <TabsTrigger value="sources">Sources</TabsTrigger>
            </TabsList>
          </Tabs>
          <div className="mt-4 flex flex-wrap items-center gap-2">
            <Button variant="outline" size="sm" onClick={() => toast.success('Export finished', { description: 'Genk lap 5 · 1:00.655' })}>
              Success toast
            </Button>
            <Button variant="outline" size="sm" onClick={() => toast.error('Export failed', { description: 'FFmpeg exited with code 1' })}>
              Error toast
            </Button>
            <span className="ml-2 text-muted-foreground">Search <Kbd>Ctrl K</Kbd></span>
          </div>
        </Section>
      </div>
    </Page>
  );
}
