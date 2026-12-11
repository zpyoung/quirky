import type { ReactNode } from 'react'
import { AlertCircle, CheckCircle2, LoaderCircle, Unlink } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import { useIntegrationSubordinateRowClass } from './integration-card-presentation'

export type TrackerAccountVerification = { state: 'ok' | 'error'; error?: string }

export function TaskTrackerAccountRow({
  name,
  subtitle,
  verification,
  testing,
  onTest,
  onDisconnect
}: {
  name: string
  subtitle: ReactNode
  verification?: TrackerAccountVerification
  testing: boolean
  onTest: () => void
  onDisconnect: () => void
}): React.JSX.Element {
  const rowClass = useIntegrationSubordinateRowClass('flex items-center gap-3')
  return (
    <div className={rowClass}>
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium text-foreground">{name}</p>
        <p className="truncate text-xs text-muted-foreground">{subtitle}</p>
      </div>
      {verification?.state === 'ok' ? (
        <span className="flex shrink-0 items-center gap-1 text-xs text-status-success">
          <CheckCircle2 className="size-3.5" />
          {translate(
            'auto.components.settings.task.tracker.integration.cards.a2c0015fb8',
            'Verified'
          )}
        </span>
      ) : null}
      {verification?.state === 'error' ? (
        <span className="flex min-w-0 max-w-[220px] shrink items-center gap-1 truncate text-xs text-destructive">
          <AlertCircle className="size-3.5 shrink-0" />
          <span className="truncate">
            {verification.error ||
              translate(
                'auto.components.settings.providerAccountScope.statusLookupFailed',
                'Could not check this host. Try again.'
              )}
          </span>
        </span>
      ) : null}
      <Button variant="outline" size="sm" onClick={onTest} disabled={testing}>
        {testing ? (
          <>
            <LoaderCircle className="size-3.5 mr-1.5 animate-spin" />
            {translate(
              'auto.components.settings.task.tracker.integration.cards.3e7c10d286',
              'Testing...'
            )}
          </>
        ) : (
          translate('auto.components.settings.task.tracker.integration.cards.c24e56c532', 'Test')
        )}
      </Button>
      <button
        type="button"
        onClick={onDisconnect}
        aria-label={translate(
          'auto.components.settings.task.tracker.integration.cards.dd3529015d',
          'Disconnect {{value0}}',
          { value0: name }
        )}
        className="rounded-md p-1 text-muted-foreground/50 transition-colors hover:text-destructive"
      >
        <Unlink className="size-3.5" />
      </button>
    </div>
  )
}
