import React, { useState } from 'react'
import { GitBranch, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { translate } from '@/i18n/i18n'
import {
  WORKFLOW_MAX_ACTIVE_LIMIT,
  WORKFLOW_TIME_CONDITION_MAX_DAYS,
  type Approval,
  type WorkflowDefinition,
  type WorkflowTrigger
} from '../../../../../shared/issues/workflows/workflow-types'
import { FlowInspectorShell } from '../../flow-canvas/FlowInspectorShell'
import { WorkflowCriteriaFields } from './workflow-editor-criteria-fields'
import { ChoiceToggle, FieldRow, WorkflowNumberInput } from './workflow-editor-fields'

type TriggerTab = 'match' | 'start'

/** What the editor knows about the saved trigger's matches; the preview line reads it. */
export type WorkflowMatchPreview =
  | { state: 'unsaved' }
  | { state: 'loading' }
  | { state: 'failed' }
  | { state: 'ready'; count: number }

type WorkflowTriggerInspectorProps = {
  definition: WorkflowDefinition
  hostMaxActive: number | null
  /** False for a folder project, which has no unmerged branches to guard. */
  showBranchGuard: boolean
  matches: WorkflowMatchPreview
  onChange: (next: WorkflowDefinition) => void
  /** Opens the Run on these dialog; the button is disabled while nothing matches. */
  onRunOnThese?: () => void
  onClose: () => void
}

const DEFAULT_TIME_DAYS = 7

function MatchPreviewLine({
  matches,
  onRunOnThese
}: {
  matches: WorkflowMatchPreview
  onRunOnThese?: () => void
}): React.JSX.Element {
  let text: string
  switch (matches.state) {
    case 'unsaved':
      return (
        <p data-slot="workflow-match-preview" className="text-xs text-muted-foreground">
          {translate(
            'issues.workflows.match.unsaved',
            'Save the workflow to see which issues match.'
          )}
        </p>
      )
    case 'loading':
      text = translate('issues.workflows.match.loading', 'Checking matches…')
      break
    case 'failed':
      text = translate('issues.workflows.match.failed', "Couldn't check matches.")
      break
    case 'ready':
      text =
        matches.count === 1
          ? translate('issues.workflows.match.one', '1 issue matches today.')
          : translate('issues.workflows.match.many', '{{total}} issues match today.', {
              total: matches.count
            })
      break
  }
  const count = matches.state === 'ready' ? matches.count : 0
  return (
    <div
      data-slot="workflow-match-preview"
      className="flex items-center gap-3 rounded-lg border border-border bg-muted/30 px-3 py-2"
    >
      <p className="min-w-0 flex-1 text-xs">
        <span className="font-medium">{text}</span>{' '}
        {matches.state === 'ready' && count > 0 ? (
          <span className="text-muted-foreground">
            {translate('issues.workflows.match.wontStart', "They won't start unless you ask.")}
          </span>
        ) : null}
      </p>
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={count === 0 || !onRunOnThese}
        onClick={onRunOnThese}
      >
        {translate('issues.workflows.match.runOnThese', 'Run on these…')}
      </Button>
    </div>
  )
}

function TimeConditionRow({
  label,
  days,
  onChange,
  onRemove
}: {
  label: string
  days: number
  onChange: (days: number) => void
  onRemove: () => void
}): React.JSX.Element {
  return (
    <div className="flex items-center gap-2">
      <span className="w-28 shrink-0 text-xs text-muted-foreground">{label}</span>
      <WorkflowNumberInput
        value={days}
        min={1}
        max={WORKFLOW_TIME_CONDITION_MAX_DAYS}
        ariaLabel={label}
        onCommit={onChange}
      />
      <span className="flex-1 text-xs text-muted-foreground">
        {translate('issues.workflows.trigger.days', 'days')}
      </span>
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        aria-label={translate('issues.workflows.criteria.remove', 'Remove criterion')}
        onClick={onRemove}
      >
        <X className="size-3" />
      </Button>
    </div>
  )
}

/** The trigger's own settings: what it matches, how a start is approved and how many runs go at once. */
export function WorkflowTriggerInspector({
  definition,
  hostMaxActive,
  showBranchGuard,
  matches,
  onChange,
  onRunOnThese,
  onClose
}: WorkflowTriggerInspectorProps): React.JSX.Element {
  const [tab, setTab] = useState<TriggerTab>('match')
  const { trigger } = definition
  const patchTrigger = (patch: Partial<WorkflowTrigger>): void =>
    onChange({ ...definition, trigger: { ...trigger, ...patch } })
  const clearTime = (key: 'untouchedDays' | 'inStatusDays'): void => {
    const next = { ...trigger }
    delete next[key]
    onChange({ ...definition, trigger: next })
  }

  const untouchedLabel = translate('issues.workflows.trigger.untouchedFor', 'Untouched for')
  const inStatusLabel = translate('issues.workflows.trigger.inStatusFor', 'In status for')
  const extraAddItems = [
    ...(trigger.untouchedDays === undefined
      ? [
          {
            label: translate('issues.workflows.trigger.addUntouched', 'Untouched for N days'),
            onSelect: () => patchTrigger({ untouchedDays: DEFAULT_TIME_DAYS })
          }
        ]
      : []),
    ...(trigger.inStatusDays === undefined
      ? [
          {
            label: translate('issues.workflows.trigger.addInStatus', 'In status for N days'),
            onSelect: () => patchTrigger({ inStatusDays: DEFAULT_TIME_DAYS })
          }
        ]
      : [])
  ]

  const approvalOptions: { value: Approval; label: string }[] = [
    { value: 'ask', label: translate('issues.workflows.trigger.approvalAsk', 'Ask first') },
    {
      value: 'auto',
      label: translate('issues.workflows.trigger.approvalAuto', 'Start automatically')
    }
  ]

  return (
    <FlowInspectorShell
      ariaLabel={translate('issues.workflows.trigger.ariaLabel', 'Trigger settings')}
      slot="workflow-trigger-inspector"
      title={
        <div className="min-w-0">
          <p className="text-2xs text-muted-foreground">
            {translate('issues.workflows.kind.trigger', 'Trigger')}
          </p>
          <p className="truncate text-sm font-semibold">
            {translate('issues.workflows.canvas.triggerSummary', 'Issue starts matching')}
          </p>
        </div>
      }
      tabs={[
        { id: 'match', label: translate('issues.workflows.trigger.tabMatch', 'Match') },
        { id: 'start', label: translate('issues.workflows.trigger.tabStart', 'Start work') }
      ]}
      activeTab={tab}
      onTabChange={(next) => {
        if (next === 'match' || next === 'start') {
          setTab(next)
        }
      }}
      tabsLabel={translate('issues.workflows.trigger.tabs', 'Trigger sections')}
      closeLabel={translate('issues.workflows.inspector.close', 'Close')}
      tabErrorLabel={translate('issues.workflows.inspector.tabHasError', 'has an error')}
      onClose={onClose}
    >
      {tab === 'match' ? (
        <div className="space-y-4">
          <FieldRow label={translate('issues.workflows.trigger.criteria', 'Criteria')}>
            <WorkflowCriteriaFields
              criteria={trigger.match}
              onChange={(match) => patchTrigger({ match })}
              extraAddItems={extraAddItems}
            >
              {trigger.untouchedDays !== undefined ? (
                <TimeConditionRow
                  label={untouchedLabel}
                  days={trigger.untouchedDays}
                  onChange={(untouchedDays) => patchTrigger({ untouchedDays })}
                  onRemove={() => clearTime('untouchedDays')}
                />
              ) : null}
              {trigger.inStatusDays !== undefined ? (
                <TimeConditionRow
                  label={inStatusLabel}
                  days={trigger.inStatusDays}
                  onChange={(inStatusDays) => patchTrigger({ inStatusDays })}
                  onRemove={() => clearTime('inStatusDays')}
                />
              ) : null}
            </WorkflowCriteriaFields>
          </FieldRow>

          {showBranchGuard ? (
            <FieldRow
              label={translate('issues.workflows.trigger.guard', 'Built-in guard')}
              hint={translate(
                'issues.workflows.trigger.guardHint',
                'Issues an agent filed from an unmerged branch wait until that branch merges. Always on.'
              )}
            >
              <div
                data-slot="workflow-branch-guard-line"
                className="inline-flex items-center gap-1.5 text-xs text-muted-foreground"
              >
                <GitBranch className="size-3.5" />
                {translate('issues.workflows.canvas.branchGuard', 'Waits for unmerged branches')}
              </div>
            </FieldRow>
          ) : null}

          <div className="flex items-start justify-between gap-3">
            <div className="space-y-1">
              <p className="text-xs font-medium">
                {translate(
                  'issues.workflows.trigger.acceptAutomation',
                  'Issues filed by automation'
                )}
              </p>
              <p className="text-2xs text-muted-foreground">
                {translate(
                  'issues.workflows.trigger.acceptAutomationHint',
                  'Match issues that workflows filed, up to 3 hops from the original issue.'
                )}
              </p>
            </div>
            <Switch
              checked={trigger.acceptAutomationFiled}
              aria-label={translate(
                'issues.workflows.trigger.acceptAutomation',
                'Issues filed by automation'
              )}
              onCheckedChange={(acceptAutomationFiled) => patchTrigger({ acceptAutomationFiled })}
            />
          </div>

          <MatchPreviewLine matches={matches} onRunOnThese={onRunOnThese} />
        </div>
      ) : (
        <div className="space-y-4">
          <FieldRow
            label={translate('issues.workflows.trigger.approval', 'Start work')}
            hint={translate(
              'issues.workflows.trigger.approvalHint',
              'The workflow default. A start-work step can override it.'
            )}
          >
            <ChoiceToggle
              value={definition.approval}
              options={approvalOptions}
              ariaLabel={translate('issues.workflows.trigger.approval', 'Start work')}
              onChange={(approval) => onChange({ ...definition, approval })}
            />
          </FieldRow>
          <FieldRow
            label={translate('issues.workflows.trigger.maxActive', 'Max active work')}
            hint={
              hostMaxActive === null
                ? translate('issues.workflows.trigger.maxActiveHint', "Waits don't count.")
                : translate(
                    'issues.workflows.trigger.maxActiveHostHint',
                    "Waits don't count. Global max {{max}}.",
                    { max: hostMaxActive }
                  )
            }
          >
            <WorkflowNumberInput
              value={definition.maxActive}
              min={1}
              max={WORKFLOW_MAX_ACTIVE_LIMIT}
              ariaLabel={translate('issues.workflows.trigger.maxActive', 'Max active work')}
              onCommit={(maxActive) => onChange({ ...definition, maxActive })}
            />
          </FieldRow>
        </div>
      )}
    </FlowInspectorShell>
  )
}
