import { cn } from '@/lib/utils'

export type IntegrationStatusTone = 'connected' | 'attention' | 'neutral'

const TONE_CLASSES: Record<IntegrationStatusTone, { pill: string; dot: string }> = {
  connected: {
    pill: 'border-status-success-border bg-status-success-background text-status-success-foreground',
    dot: 'bg-status-success'
  },
  attention: {
    pill: 'border-status-warning-border bg-status-warning-background text-status-warning-foreground',
    dot: 'bg-status-warning'
  },
  neutral: {
    pill: 'border-border bg-background text-muted-foreground',
    dot: 'bg-muted-foreground'
  }
}

export function IntegrationStatusPill({
  tone,
  children
}: {
  tone: IntegrationStatusTone
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-medium',
        TONE_CLASSES[tone].pill
      )}
    >
      <span className={cn('size-1.5 rounded-full', TONE_CLASSES[tone].dot)} />
      {children}
    </span>
  )
}
