import { useTranslation } from 'react-i18next';
import { AlertTriangle, Camera, Check, CircleSlash, Clock, Sparkles, VideoOff, XCircle } from 'lucide-react';
import type { Session } from '@/backend/types';
import { cn } from '@/lib/utils';

export type SyncState = 'user' | 'auto' | 'review' | 'failed' | 'unset' | 'novideo' | 'camera';

/** Where a session's video sync stands. */
export function syncState(s: Pick<Session, 'matched' | 'video_paths' | 'sync_offset' | 'sync_source' | 'sync_review' | 'auto_sync_failed'>): SyncState {
  const hasVideo = s.matched && (s.video_paths?.length ?? 0) > 0;
  if (!hasVideo) return 'novideo';
  if (s.sync_source === 'camera') return 'camera';
  if (s.sync_review) return 'review';
  if (s.sync_offset != null && s.sync_source === 'user') return 'user';
  if (s.sync_offset != null && s.sync_source === 'auto') return 'auto';
  if (s.sync_offset != null) return 'user';
  if (s.auto_sync_failed) return 'failed';
  return 'unset';
}

const STYLE: Record<SyncState, { icon: typeof Check; cls: string }> = {
  user: { icon: Check, cls: 'text-success bg-success-soft' },
  auto: { icon: Sparkles, cls: 'text-info bg-info-soft' },
  camera: { icon: Camera, cls: 'text-success bg-success-soft' },
  review: { icon: AlertTriangle, cls: 'text-warning bg-warning-soft' },
  failed: { icon: XCircle, cls: 'text-destructive bg-danger-soft' },
  unset: { icon: Clock, cls: 'text-muted-foreground bg-muted' },
  novideo: { icon: VideoOff, cls: 'text-muted-foreground bg-transparent' },
};

export function SyncBadge({ state, compact, className }: { state: SyncState; compact?: boolean; className?: string }) {
  const { t } = useTranslation();
  const { icon: Icon, cls } = STYLE[state] ?? { icon: CircleSlash, cls: '' };
  const label = t(`sync.${state}`);
  return (
    <span
      title={t(`sync.${state}Hint`)}
      className={cn(
        'inline-flex h-5 items-center gap-1 rounded-full px-1.5 text-2xs font-medium whitespace-nowrap',
        cls,
        className,
      )}
    >
      <Icon className="size-3" strokeWidth={2.5} />
      {!compact && label}
    </span>
  );
}
