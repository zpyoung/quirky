import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ChevronsUpDown, Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList
} from '@/components/ui/command'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { translate } from '@/i18n/i18n'
import type { IssueRecord } from '../../../../../shared/issues/issue-types'
import type { WorkflowDryRun } from '../../../../../shared/issues/workflows/workflow-run-types'
import type { WorkflowDefinition } from '../../../../../shared/issues/workflows/workflow-types'
import type { RuntimeClientTarget } from '../../../../../shared/runtime-client-target'
import { issueWorkflowsTest } from '@/runtime/runtime-issue-workflows-client'
import type { IssueTarget } from '@/runtime/runtime-issues-client'
import { FlowInspectorShell } from '../../flow-canvas/FlowInspectorShell'
import { FieldRow, OptionSelect, type FieldOption } from './workflow-editor-fields'
import { workflowKindLabel } from './workflow-editor-model'

type WorkflowTestPanelProps = {
  client: RuntimeClientTarget
  target: IssueTarget
  /** The slug, or the id a new workflow's file declares. */
  workflow: string
  /** The draft text, so an unsaved workflow can be tested. */
  yaml: string
  definition: WorkflowDefinition | null
  /** Issues the picker offers; closed ones are left out. */
  issues: readonly IssueRecord[]
  /** The path the canvas should highlight, or null once there is no result to show. */
  onPath: (path: WorkflowDryRun['path'] | null) => void
  onClose: () => void
}

type Assumable = { stepId: string; outcomes: readonly string[] }

function assumableSteps(definition: WorkflowDefinition | null): Assumable[] {
  return Object.entries(definition?.steps ?? {}).flatMap(([stepId, step]): Assumable[] => {
    if (step.type === 'action') {
      return [{ stepId, outcomes: ['done', 'failed'] }]
    }
    return step.type === 'wait' ? [{ stepId, outcomes: ['met', 'not_met'] }] : []
  })
}

function outcomeLabel(outcome: string): string {
  switch (outcome) {
    case 'failed':
      return translate('issues.workflows.output.failed', 'Failed')
    case 'met':
      return translate('issues.workflows.output.met', 'Met')
    case 'not_met':
      return translate('issues.workflows.output.notMet', 'Not met')
    default:
      return translate('issues.workflows.output.done', 'Done')
  }
}

function resultLines(result: WorkflowDryRun): string[] {
  const lines: string[] = []
  if (result.winner) {
    lines.push(
      translate(
        'issues.workflows.test.winner',
        'This workflow wins: number {{position}} in the list, with {{matching}} matching in all.',
        { position: result.winner.position, matching: result.winner.matching }
      )
    )
  } else {
    lines.push(translate('issues.workflows.test.noWinner', 'No workflow would take this issue.'))
  }
  if (result.alsoRuns.length > 0) {
    lines.push(
      translate('issues.workflows.test.alsoRuns', 'Also runs alongside: {{names}}.', {
        names: result.alsoRuns.join(', ')
      })
    )
  }
  if (result.skip) {
    lines.push(result.skip)
  }
  lines.push(result.guard)
  lines.push(...result.path.map((entry) => entry.explanation))
  if (result.approval) {
    lines.push(
      result.approval.mode === 'ask'
        ? translate(
            'issues.workflows.test.asksFirst',
            'It asks first. The card would read: {{summary}}',
            {
              summary: result.approval.summary
            }
          )
        : translate('issues.workflows.test.startsAuto', 'It starts automatically: {{summary}}', {
            summary: result.approval.summary
          })
    )
  }
  lines.push(result.cap)
  if (result.hold) {
    lines.push(result.hold)
  }
  return lines.filter((line) => line.length > 0)
}

function IssuePicker({
  issues,
  selected,
  onSelect
}: {
  issues: readonly IssueRecord[]
  selected: IssueRecord | null
  onSelect: (issue: IssueRecord) => void
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="w-full justify-between"
          aria-label={translate('issues.workflows.test.issue', 'Test against')}
        >
          <span className="truncate">
            {selected
              ? `${selected.id} ${selected.title}`
              : translate('issues.workflows.test.pickIssue', 'Pick an issue')}
          </span>
          <ChevronsUpDown className="size-3.5 opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-80">
        <Command surface="inline" density="menu">
          <CommandInput
            placeholder={translate('issues.workflows.test.searchIssues', 'Find an issue')}
          />
          <CommandList>
            <CommandEmpty>
              {translate('issues.workflows.test.noIssues', 'No open issues')}
            </CommandEmpty>
            <CommandGroup>
              {issues.map((issue) => (
                <CommandItem
                  key={issue.uid}
                  value={`${issue.id} ${issue.title}`}
                  onSelect={() => {
                    setOpen(false)
                    onSelect(issue)
                  }}
                >
                  <span className="shrink-0 font-mono text-2xs text-muted-foreground">
                    {issue.id}
                  </span>
                  <span className="truncate">{issue.title}</span>
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}

/** Dry-run panel: pick an issue, assume how start-work and wait steps end, and read what would happen. Nothing is started. */
export function WorkflowTestPanel({
  client,
  target,
  workflow,
  yaml,
  definition,
  issues,
  onPath,
  onClose
}: WorkflowTestPanelProps): React.JSX.Element {
  const [issue, setIssue] = useState<IssueRecord | null>(null)
  const [assume, setAssume] = useState<Record<string, string>>({})
  const [result, setResult] = useState<WorkflowDryRun | null>(null)
  const [running, setRunning] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const openIssues = useMemo(
    () =>
      issues.filter((candidate) => candidate.status !== 'done' && candidate.status !== 'canceled'),
    [issues]
  )
  const steps = useMemo(() => assumableSteps(definition), [definition])
  const latestRequest = useRef(0)
  useEffect(
    () => () => {
      latestRequest.current += 1
    },
    []
  )

  const run = useCallback(
    async (nextIssue: IssueRecord, nextAssume: Record<string, string>): Promise<void> => {
      latestRequest.current += 1
      const request = latestRequest.current
      const isLatest = (): boolean => latestRequest.current === request
      setRunning(true)
      setError(null)
      try {
        const dryRun = await issueWorkflowsTest(client, {
          target,
          workflow,
          yaml,
          issue: nextIssue.id,
          ...(Object.keys(nextAssume).length > 0 ? { assume: nextAssume } : {})
        })
        if (!isLatest()) {
          return
        }
        setResult(dryRun)
        onPath(dryRun.path)
      } catch (failure) {
        if (!isLatest()) {
          return
        }
        setResult(null)
        onPath(null)
        setError(
          failure instanceof Error
            ? failure.message
            : translate('issues.workflows.test.failed', "Couldn't run the test.")
        )
      } finally {
        if (isLatest()) {
          setRunning(false)
        }
      }
    },
    [client, target, workflow, yaml, onPath]
  )

  const outcomeOptions = (outcomes: readonly string[]): FieldOption<string>[] =>
    outcomes.map((value) => ({ value, label: outcomeLabel(value) }))

  return (
    <FlowInspectorShell
      ariaLabel={translate('issues.workflows.test.ariaLabel', 'Test workflow')}
      slot="workflow-test-panel"
      title={
        <p className="truncate text-sm font-semibold">
          {translate('issues.workflows.test.title', 'Test workflow')}
        </p>
      }
      tabs={[{ id: 'result', label: translate('issues.workflows.test.tab', 'What would happen') }]}
      activeTab="result"
      onTabChange={() => {}}
      tabsLabel={translate('issues.workflows.test.tabs', 'Test sections')}
      closeLabel={translate('issues.workflows.test.exit', 'Exit test')}
      tabErrorLabel={translate('issues.workflows.inspector.tabHasError', 'has an error')}
      onClose={onClose}
    >
      <div className="space-y-4">
        <FieldRow label={translate('issues.workflows.test.issue', 'Test against')}>
          <IssuePicker
            issues={openIssues}
            selected={issue}
            onSelect={(next) => {
              setIssue(next)
              void run(next, assume)
            }}
          />
        </FieldRow>

        {steps.length > 0 ? (
          <FieldRow label={translate('issues.workflows.test.assume', 'Assume outcomes')}>
            <div className="space-y-1.5">
              {steps.map((step) => {
                const definitionStep = definition?.steps[step.stepId]
                const kind = definitionStep?.type === 'action' ? definitionStep.action : 'wait'
                return (
                  <div key={step.stepId} className="flex items-center gap-2">
                    <span className="min-w-0 flex-1 truncate text-xs">
                      <span className="font-mono">{step.stepId}</span>{' '}
                      <span className="text-muted-foreground">{workflowKindLabel(kind)}</span>
                    </span>
                    <OptionSelect
                      value={assume[step.stepId] ?? step.outcomes[0]}
                      options={outcomeOptions(step.outcomes)}
                      ariaLabel={step.stepId}
                      onChange={(value) => {
                        const next = { ...assume, [step.stepId]: value }
                        setAssume(next)
                        if (issue) {
                          void run(issue, next)
                        }
                      }}
                    />
                  </div>
                )
              })}
            </div>
          </FieldRow>
        ) : null}

        <div className="space-y-2" aria-live="polite">
          <p className="text-xs font-medium">
            {translate('issues.workflows.test.whatWouldHappen', 'What would happen')}
          </p>
          {running ? (
            <p className="flex items-center gap-2 text-xs text-muted-foreground">
              <Loader2 className="size-3.5 animate-spin" />
              {translate('issues.workflows.test.running', 'Working it out…')}
            </p>
          ) : null}
          {error ? (
            <p role="alert" className="text-xs text-destructive">
              {error}
            </p>
          ) : null}
          {!running && !error && !result ? (
            <p className="text-xs text-muted-foreground">
              {translate(
                'issues.workflows.test.empty',
                'Pick an issue to see what the workflow would do.'
              )}
            </p>
          ) : null}
          {result ? (
            <ol className="list-decimal space-y-1.5 pl-4 text-xs" data-slot="workflow-test-result">
              {resultLines(result).map((line, index) => (
                <li key={`${index}-${line}`}>{line}</li>
              ))}
            </ol>
          ) : null}
          {issue ? (
            <Button
              type="button"
              variant="outline"
              size="xs"
              disabled={running}
              onClick={() => void run(issue, assume)}
            >
              {translate('issues.workflows.test.rerun', 'Test the draft again')}
            </Button>
          ) : null}
        </div>
      </div>
    </FlowInspectorShell>
  )
}
