import { useState } from 'react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import type { CloseWorkstreamModalData } from '@/fork-workstreams/workstreams-slice'
import { selectWorkstreamHomeHostId } from '@/fork-workstreams/workstream-selectors'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import type { Workstream } from '../../../../../shared/fork-workstreams/workstream-types'
import { focusWorkstreamHome } from '../workstream-home-navigation'

/** Name, tracker and branch chips, the liaison switch, and the standing rules, home folder and close entry points. */
export function DashboardHeader({
  workstream,
  ruleCount,
  onOpenRules
}: {
  workstream: Workstream
  ruleCount: number
  onOpenRules: () => void
}): React.JSX.Element {
  const [pending, setPending] = useState(false)
  const homeHostId = useAppStore((state) => selectWorkstreamHomeHostId(state, workstream))
  const runWorkstreamMutation = useAppStore((state) => state.runWorkstreamMutation)
  const openModal = useAppStore((state) => state.openModal)
  const liaisonOn = workstream.settings.liaisonEnabled === true

  const toggleLiaison = (enabled: boolean): void => {
    setPending(true)
    runWorkstreamMutation(workstream.id, 'setLiaisonEnabled', { id: workstream.id, enabled })
      .catch((error: unknown) =>
        toast.error(
          translate(
            'components.fork-workstreams.dashboard.liaisonToggleFailed',
            'Could not change the liaison setting'
          ),
          { description: error instanceof Error ? error.message : undefined }
        )
      )
      .finally(() => setPending(false))
  }

  return (
    <header className="flex flex-wrap items-center gap-2" data-testid="dashboard-header">
      <h1 className="min-w-0 truncate text-lg font-semibold">{workstream.name}</h1>
      {workstream.tracker ? (
        <Badge variant="secondary" title={workstream.tracker.title}>
          {workstream.tracker.key}
        </Badge>
      ) : null}
      <Badge variant="outline">{workstream.branchBase}</Badge>
      <span className="flex-1" />
      <label className="flex items-center gap-2 text-sm">
        <Switch
          checked={liaisonOn}
          disabled={pending}
          onCheckedChange={toggleLiaison}
          aria-label={translate(
            'components.fork-workstreams.dashboard.liaisonSwitchLabel',
            'Liaison'
          )}
        />
        {liaisonOn
          ? translate('components.fork-workstreams.dashboard.liaisonOn', 'Liaison on')
          : translate('components.fork-workstreams.dashboard.liaisonOff', 'Liaison off')}
      </label>
      <Button type="button" variant="outline" size="sm" onClick={onOpenRules}>
        {translate(
          'components.fork-workstreams.dashboard.standingRules',
          'Standing rules ({{count}})',
          {
            count: ruleCount
          }
        )}
      </Button>
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() => focusWorkstreamHome({ ...workstream.home, hostId: homeHostId })}
      >
        {translate('components.fork-workstreams.panel.openFolder', 'Open folder')}
      </Button>
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() => {
          const data: CloseWorkstreamModalData = { workstreamId: workstream.id }
          openModal('close-workstream', data)
        }}
      >
        {translate('components.fork-workstreams.panel.close', 'Close workstream…')}
      </Button>
    </header>
  )
}
