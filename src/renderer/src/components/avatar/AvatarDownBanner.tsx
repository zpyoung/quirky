import { useState } from 'react'
import { AlertCircle } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import type { AvatarDownReason, InboxItem } from '../../../../shared/avatar/avatar-types'
import { AvatarItemAnswerControls } from './blocks/AvatarItemAnswerControls'
import { setAvatarEnabled } from './use-avatar-state'

function bannerText(reason: AvatarDownReason | null): string {
  switch (reason) {
    case 'disabled':
      return translate(
        'components.avatar.down.disabled',
        'The avatar is off, so workstreams, loops and agents reach you directly.'
      )
    case 'usage':
      return translate(
        'components.avatar.down.usage',
        'The avatar ran out of usage, so workstreams, loops and agents reach you directly until it resets.'
      )
    case 'no-eligible-engine':
      return translate(
        'components.avatar.down.noEngine',
        "The avatar's engine can't run it. Choose Claude in Settings."
      )
    case 'restart-budget':
      return translate(
        'components.avatar.down.restartBudget',
        'The avatar stopped after restarting too often, so workstreams, loops and agents reach you directly.'
      )
    case 'crashed':
    case null:
      return translate(
        'components.avatar.down.crashed',
        "The avatar isn't running, so workstreams, loops and agents are reaching you directly."
      )
  }
}

function useItemAction(): {
  pending: boolean
  error: string | null
  run: (action: () => Promise<void>) => void
} {
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const run = (action: () => Promise<void>): void => {
    setPending(true)
    setError(null)
    void action()
      .catch((caught: unknown) =>
        setError(caught instanceof Error ? caught.message : String(caught))
      )
      .finally(() => setPending(false))
  }
  return { pending, error, run }
}

function sourceLabel(item: InboxItem): string {
  switch (item.kind) {
    case 'workstream-decision':
    case 'workstream-escalation':
      return translate('components.avatar.items.sourceLiaison', 'Workstream liaison')
    case 'heimdall-approval':
    case 'heimdall-escalation':
      return translate('components.avatar.items.sourceWatcher', 'Watcher')
    case 'loop-needs-you':
    case 'loop-paused':
    case 'loop-cap':
      return translate('components.avatar.items.sourceLoop', 'Loop')
    case 'ask':
      return translate('components.avatar.items.sourceAsk', 'Agent question')
    case 'failed':
    case 'finished':
    case 'reopened':
      return translate('components.avatar.items.sourceWork', 'Work')
  }
}

/**
 * The down pane's banner: why the avatar isn't running and how to bring it back, then every item
 * reaching you directly with its answer controls.
 */
export function AvatarDownBanner({
  reason,
  items
}: {
  reason: AvatarDownReason | null
  items: readonly InboxItem[]
}): React.JSX.Element {
  const restart = useItemAction()
  const openSettings = useAppStore((s) => s.openSettingsPage)
  return (
    <div data-testid="avatar-down-banner" className="flex flex-col gap-3 px-3 py-3">
      <div
        role="status"
        className="flex items-start gap-2 rounded-md border border-status-warning-border bg-status-warning-background px-3 py-2 text-sm text-status-warning-foreground"
      >
        <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden />
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <span>{bannerText(reason)}</span>
          <div className="flex items-center gap-2">
            {reason === 'no-eligible-engine' ? (
              <Button size="xs" variant="outline" onClick={() => openSettings()}>
                {translate('components.avatar.down.openSettings', 'Open settings')}
              </Button>
            ) : reason === 'usage' ? null : (
              <Button
                size="xs"
                variant="outline"
                disabled={restart.pending}
                onClick={() => restart.run(() => setAvatarEnabled(true))}
              >
                {reason === 'disabled'
                  ? translate('components.avatar.down.turnOn', 'Turn on')
                  : translate('components.avatar.down.restart', 'Restart')}
              </Button>
            )}
            {restart.error ? (
              <span role="alert" className="text-xs text-destructive">
                {restart.error}
              </span>
            ) : null}
          </div>
        </div>
      </div>
      {items.length > 0 ? (
        <ul className="flex flex-col gap-2" data-testid="avatar-direct-items">
          {items.map((item) => (
            <li
              key={item.id}
              data-testid="avatar-direct-item"
              className="flex flex-col gap-2 rounded-md border border-border bg-card px-3 py-2"
            >
              <p className="text-sm text-card-foreground">
                <span className="font-medium">{sourceLabel(item)}</span>
                <span className="text-muted-foreground"> · </span>
                <span className="line-clamp-3">{item.summary ?? item.originalText}</span>
              </p>
              <AvatarItemAnswerControls item={item} />
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  )
}
