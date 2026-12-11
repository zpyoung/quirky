import { Switch } from '@/components/ui/switch'
import { translate } from '@/i18n/i18n'
import type { WorkstreamSettings } from '../../../../shared/fork-workstreams/workstream-types'
import { DecisionActionError, useWorkstreamMutationAction } from './WorkstreamDecisionBatchRow'

function PermissionRow({
  label,
  description,
  checked,
  disabled,
  onChange
}: {
  label: string
  description: string
  checked: boolean
  disabled: boolean
  onChange: (checked: boolean) => void
}): React.JSX.Element {
  return (
    <label className="flex items-start gap-2 text-sm">
      <Switch
        checked={checked}
        disabled={disabled}
        onCheckedChange={onChange}
        aria-label={label}
        className="mt-0.5"
      />
      <span className="flex min-w-0 flex-col">
        <span>{label}</span>
        <span className="text-xs text-muted-foreground">{description}</span>
      </span>
    </label>
  )
}

/** What the user lets the orchestrator do without asking; only the user can change these. */
export function WorkstreamPermissionSwitches({
  workstreamId,
  settings
}: {
  workstreamId: string
  settings: WorkstreamSettings
}): React.JSX.Element {
  const action = useWorkstreamMutationAction(workstreamId)
  return (
    <section data-testid="workstream-permissions" className="flex flex-col gap-2">
      <PermissionRow
        label={translate(
          'components.fork-workstreams.panel.autoApproveWorkerStarts',
          'Start workers without asking'
        )}
        description={translate(
          'components.fork-workstreams.panel.autoApproveWorkerStartsHint',
          'In worktrees of repos this workstream already works in'
        )}
        checked={settings.autoApproveWorkerStarts === true}
        disabled={action.pending}
        onChange={(checked) =>
          void action.run('updateSettings', { id: workstreamId, autoApproveWorkerStarts: checked })
        }
      />
      <p className="text-xs text-muted-foreground">
        {translate(
          'components.fork-workstreams.panel.manualReviewReadiness',
          'After QA, mark the draft ready from its review page. Workstreams do not do this automatically.'
        )}
      </p>
      <DecisionActionError error={action.error} />
    </section>
  )
}
