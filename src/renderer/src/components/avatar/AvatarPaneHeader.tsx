import { Bot } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import { structuredAgentLabel } from '@/lib/structured-agent-session-launch-label'
import { useAppStore } from '@/store'
import type { AvatarSessionState } from '../../../../shared/avatar/avatar-types'
import type { RateLimitWindow } from '../../../../shared/rate-limit-types'
import { openAvatarRules } from './open-avatar-tab'

function formatClock(at: number): string {
  return new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}

/** Account usage of the avatar's engine: the session window's share used and when it resets. */
export function avatarUsageText(window: RateLimitWindow | null | undefined): string | null {
  if (!window) {
    return null
  }
  const percent = Math.round(window.usedPercent)
  return window.resetsAt
    ? translate('components.avatar.header.usageWithReset', '{{percent}}% used · resets {{time}}', {
        percent,
        time: formatClock(window.resetsAt)
      })
    : translate('components.avatar.header.usage', '{{percent}}% used', { percent })
}

function useEngineUsage(engine: string | null): string | null {
  const window = useAppStore((s) =>
    engine === 'claude' ? (s.rateLimits.claude?.session ?? null) : null
  )
  return avatarUsageText(window)
}

/** The pane's header: the avatar's name, its engine and account usage, and the way to its rules. */
export function AvatarPaneHeader({
  session,
  unreachable = false,
  ruleCount
}: {
  session: AvatarSessionState | null
  unreachable?: boolean
  ruleCount: number
}): React.JSX.Element {
  const configured = useAppStore((s) => s.settings?.avatar?.engine ?? null)
  const down = session === null || session.status === 'down'
  const engine = session?.engine ?? configured?.agent ?? null
  const usage = useEngineUsage(down ? null : engine)
  const engineLabel = engine
    ? [structuredAgentLabel(engine), configured?.model ?? null].filter(Boolean).join(' · ')
    : null

  return (
    <div
      data-testid="avatar-pane-header"
      className="flex shrink-0 items-center gap-2 border-b border-border px-3 py-2"
    >
      <Bot className="size-4 shrink-0 text-muted-foreground" aria-hidden />
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-sm font-medium text-foreground">
          {translate('components.avatar.header.name', 'Avatar')}
        </span>
        <span className="truncate text-xs text-muted-foreground">
          {unreachable
            ? translate('components.avatar.header.unreachable', 'connection unavailable')
            : down
              ? translate('components.avatar.header.stopped', 'stopped')
              : [engineLabel, usage].filter(Boolean).join(' · ')}
        </span>
      </div>
      <Button variant="ghost" size="xs" onClick={openAvatarRules}>
        {translate('components.avatar.header.rules', 'Rules ({{count}})', { count: ruleCount })}
      </Button>
    </div>
  )
}
