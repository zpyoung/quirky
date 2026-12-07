import { AlertTriangle } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import { useLiaisonEnable } from './use-liaison-enable'

/** Shown while the liaison is switched on but stopped; Restart asks the owning host to relaunch it. */
export function LiaisonDownBanner({ workstreamId }: { workstreamId: string }): React.JSX.Element {
  const { pending, enable } = useLiaisonEnable(workstreamId, 'restart')

  return (
    <div
      role="status"
      data-testid="liaison-down-banner"
      className="flex items-center gap-2 rounded-lg border border-status-warning-border bg-status-warning-background px-3 py-2 text-sm text-status-warning-foreground"
    >
      <AlertTriangle className="size-4 shrink-0" aria-hidden="true" />
      <span className="flex-1">
        {translate(
          'components.fork-workstreams.dashboard.liaisonDown',
          'The liaison isn’t running, so worker questions reach you one at a time, as before.'
        )}
      </span>
      <Button type="button" variant="outline" size="sm" disabled={pending} onClick={enable}>
        {translate('components.fork-workstreams.dashboard.restartLiaison', 'Restart liaison')}
      </Button>
    </div>
  )
}
