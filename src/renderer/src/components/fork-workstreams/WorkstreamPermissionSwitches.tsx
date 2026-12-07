import { Switch } from '@/components/ui/switch'
import { translate } from '@/i18n/i18n'
import type { WorkstreamSettings } from '../../../../shared/fork-workstreams/workstream-types'
import { DecisionActionError, useWorkstreamMutationAction } from './WorkstreamDecisionBatchRow'

type PermissionKey = 'autoApproveWorkerStarts' | 'markReadyAfterQa'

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
  const set = (key: PermissionKey, value: boolean): void => {
    void action.run('updateSettings', { id: workstreamId, [key]: value })
  }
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
        onChange={(checked) => set('autoApproveWorkerStarts', checked)}
      />
      <PermissionRow
        label={translate(
          'components.fork-workstreams.panel.markReadyAfterQa',
          'Mark PRs ready for review after QA'
        )}
        description={translate(
          'components.fork-workstreams.panel.markReadyAfterQaHint',
          'Once its QA passes; merging stays with you'
        )}
        checked={settings.markReadyAfterQa === true}
        disabled={action.pending}
        onChange={(checked) => set('markReadyAfterQa', checked)}
      />
      <DecisionActionError error={action.error} />
    </section>
  )
}
