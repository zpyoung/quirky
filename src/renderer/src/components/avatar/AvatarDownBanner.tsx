import { useState } from 'react'
import { AlertCircle } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { translate } from '@/i18n/i18n'
import { mercuryProfileFor, useMercuryProfiles } from '@/runtime/use-mercury-profiles'
import { useAppStore } from '@/store'
import type { AvatarDownReason } from '../../../../shared/avatar/avatar-types'
import { mercuryBlockText, type MercuryProfileReadiness } from '../../../../shared/mercury-profiles'
import { NeedsYouList } from '../needs-you/NeedsYouList'
import { refreshAvatarState, setAvatarEnabled } from './use-avatar-state'

const LOCAL_HOST = { kind: 'local' } as const

function engineText(mercury: MercuryProfileReadiness | null): string {
  if (mercury?.state === 'blocked') {
    return mercury.reason === 'credential-rejected'
      ? translate(
          'components.avatar.down.mercuryRejected',
          "Mercury can't run the avatar. The provider rejected this connection. Reconnect it in Avatar settings."
        )
      : translate(
          'components.avatar.down.mercuryBlocked',
          "Mercury can't run the avatar. {{reason}}",
          { reason: mercuryBlockText(mercury.reason) }
        )
  }
  return mercury
    ? translate(
        'components.avatar.down.mercuryReady',
        "Mercury is ready, but the avatar isn't running, so loops and agents are reaching you directly."
      )
    : translate(
        'components.avatar.down.noEngine',
        "The avatar's engine can't run right now. Check it in Settings."
      )
}

function bannerText(
  reason: AvatarDownReason | null,
  mercury: MercuryProfileReadiness | null
): string {
  switch (reason) {
    case 'disabled':
      return translate(
        'components.avatar.down.disabled',
        'The avatar is off, so loops and agents reach you directly.'
      )
    case 'usage':
      return translate(
        'components.avatar.down.usage',
        'The avatar ran out of usage, so loops and agents reach you directly until it resets.'
      )
    case 'no-eligible-engine':
      return engineText(mercury)
    case 'restart-budget':
      return translate(
        'components.avatar.down.restartBudget',
        'The avatar stopped after restarting too often, so loops and agents reach you directly.'
      )
    case 'crashed':
    case null:
      return translate(
        'components.avatar.down.crashed',
        "The avatar isn't running, so loops and agents are reaching you directly."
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

/**
 * The down pane's banner: why the avatar isn't running and how to bring it back, then the same
 * Needs you list the panel shows, since everything reaches you directly while it is down.
 */
export function AvatarDownBanner({
  reason,
  readError,
  showDirectItems = true
}: {
  reason: AvatarDownReason | null
  readError?: string | null
  showDirectItems?: boolean
}): React.JSX.Element {
  const restart = useItemAction()
  const engineDown = !readError && reason === 'no-eligible-engine'
  const profiles = useMercuryProfiles(LOCAL_HOST, engineDown)
  const profile = mercuryProfileFor(profiles.result, { role: 'avatar' })
  const mercury = profile?.engine === 'mercury' ? profile.readiness : null
  const openSettingsPage = useAppStore((s) => s.openSettingsPage)
  const openSettingsTarget = useAppStore((s) => s.openSettingsTarget)
  const openSettings = (): void => {
    openSettingsTarget({ pane: 'avatar', repoId: null, hostScope: { kind: 'local' } })
    openSettingsPage()
  }
  return (
    <div
      data-testid="avatar-down-banner"
      className={cn('flex min-h-0 flex-col gap-3 pt-3', showDirectItems ? 'flex-1' : 'shrink-0')}
    >
      <div
        role="status"
        className="mx-3 flex items-start gap-2 rounded-md border border-status-warning-border bg-status-warning-background px-3 py-2 text-sm text-status-warning-foreground"
      >
        <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden />
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <span>
            {readError
              ? translate(
                  'components.avatar.down.unreachable',
                  'Could not reach Avatar. Sending is paused. {{reason}}',
                  { reason: readError }
                )
              : bannerText(reason, mercury)}
          </span>
          <div className="flex items-center gap-2">
            {engineDown && mercury?.state !== 'ready' ? (
              <Button size="xs" variant="outline" onClick={openSettings}>
                {translate('components.avatar.down.openSettings', 'Open settings')}
              </Button>
            ) : !readError && reason === 'usage' ? null : (
              <Button
                size="xs"
                variant="outline"
                disabled={restart.pending}
                onClick={() =>
                  restart.run(() => (readError ? refreshAvatarState() : setAvatarEnabled(true)))
                }
              >
                {readError
                  ? translate('components.avatar.down.retry', 'Retry')
                  : reason === 'disabled'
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
      {showDirectItems ? <NeedsYouList /> : null}
    </div>
  )
}
