import React, { createContext, useContext, useEffect, useMemo, useState } from 'react'
import { Input } from '@/components/ui/input'
import { useDetectedAgents, type AgentDetectionTarget } from '@/hooks/useDetectedAgents'
import { translate } from '@/i18n/i18n'
import { getRuntimeRepoBaseRefDefault } from '@/runtime/runtime-repo-client'
import { callRuntimeRpc } from '@/runtime/runtime-rpc-client'
import { useAppStore } from '@/store'
import { getRepoExecutionHostId } from '../../../../../shared/execution-host'
import type { PipelineLibraryEntry } from '../../../../../shared/fork-workstreams/workstream-pipeline-types'
import { getProjectIdentityKey } from '../../../../../shared/project-host-setup-projection'
import type { Repo } from '../../../../../shared/repo-types'
import type { RuntimeClientTarget } from '../../../../../shared/runtime-client-target'
import { TUI_AGENT_DISPLAY_NAMES } from '../../../../../shared/tui-agent-display-names'
import { isTuiAgentEnabled } from '../../../../../shared/tui-agent-selection'
import {
  WORKFLOW_START_WORK_ACTIONS,
  WORKFLOW_WAIT_KINDS,
  type Approval,
  type StartWorkAction,
  type WorkflowStep,
  type WorkflowWaitKind
} from '../../../../../shared/issues/workflows/workflow-types'
import { workflowKindLabel } from './workflow-editor-model'
import {
  ChoiceToggle,
  FieldRow,
  OptionSelect,
  WorkflowNumberInput,
  withCurrentOption,
  type FieldOption
} from './workflow-editor-fields'

type ActionStep = Extract<WorkflowStep, { type: 'action' }>
type StartInRepoStep = Extract<ActionStep, { action: 'worktree_run' | 'new_workstream' }>
type WaitStep = Extract<WorkflowStep, { type: 'wait' }>

export const UNSET = '__unset__'
const DEFAULT_WAIT_DAYS = 7

/** The message for one field of the step, shown under the control. */
export type FieldErrors = (field: string) => string | undefined

export function FieldError({ message }: { message: string | undefined }): React.JSX.Element | null {
  return message ? (
    <p role="alert" className="text-2xs text-destructive">
      {message}
    </p>
  ) : null
}

export function TextField({
  label,
  value,
  placeholder,
  error,
  onChange
}: {
  label: string
  value: string
  placeholder?: string
  error: string | undefined
  onChange: (next: string | undefined) => void
}): React.JSX.Element {
  return (
    <FieldRow label={label}>
      <Input
        value={value}
        aria-label={label}
        aria-invalid={error ? true : undefined}
        placeholder={placeholder}
        className="h-8 text-xs"
        onChange={(event) =>
          onChange(event.target.value.length > 0 ? event.target.value : undefined)
        }
      />
      <FieldError message={error} />
    </FieldRow>
  )
}

function actionTemplate(kind: StartWorkAction, from: ActionStep): ActionStep {
  const common = {
    type: 'action' as const,
    done: from.done,
    ...(from.failed ? { failed: from.failed } : {})
  }
  switch (kind) {
    case 'worktree_run':
    case 'new_workstream':
      return { ...common, action: kind }
    case 'feed_workstream':
      return { ...common, action: kind, workstream: '' }
    case 'hand_to_bot':
      return { ...common, action: kind, bot: '' }
  }
}

function approvalOptions(): FieldOption<Approval | typeof UNSET>[] {
  return [
    {
      value: UNSET,
      label: translate('issues.workflows.step.approvalDefault', 'Use workflow default')
    },
    {
      value: 'auto',
      label: translate('issues.workflows.trigger.approvalAuto', 'Start automatically')
    },
    { value: 'ask', label: translate('issues.workflows.trigger.approvalAsk', 'Ask first') }
  ]
}

function withApproval(step: ActionStep, value: Approval | typeof UNSET): ActionStep {
  if (step.action === 'feed_workstream') {
    return step
  }
  const next = { ...step }
  if (value === UNSET) {
    delete next.approval
  } else {
    next.approval = value
  }
  return next
}

function withOptional<TKey extends 'pipeline' | 'repo' | 'base' | 'orchestrator'>(
  step: StartInRepoStep,
  key: TKey,
  value: string | undefined
): ActionStep {
  const next = { ...step }
  if (value === undefined) {
    delete next[key]
  } else {
    next[key] = value
  }
  return next
}

/** The host and project a workflow belongs to, so the start-work fields can offer what exists there. */
export type WorkflowHostScope = { client: RuntimeClientTarget; projectKey: string | undefined }

const WorkflowHostScopeContext = createContext<WorkflowHostScope | null>(null)
export const WorkflowHostScopeProvider = WorkflowHostScopeContext.Provider

function usePipelineEntries(
  client: RuntimeClientTarget | undefined
): PipelineLibraryEntry[] | null {
  const [entries, setEntries] = useState<PipelineLibraryEntry[] | null>(null)
  useEffect(() => {
    if (!client) {
      return undefined
    }
    let cancelled = false
    callRuntimeRpc<{ pipelines: PipelineLibraryEntry[] }>(client, 'pipeline.list', {})
      .then((result) => {
        if (!cancelled) {
          setEntries(result.pipelines)
        }
      })
      .catch(() => {
        if (!cancelled) {
          setEntries(null)
        }
      })
    return () => {
      cancelled = true
    }
  }, [client])
  return entries
}

function useDefaultBaseRef(repo: Repo | null): string | null {
  const [answer, setAnswer] = useState<{ repoId: string; ref: string | null } | null>(null)
  const repoId = repo?.id
  const hostId = repo ? getRepoExecutionHostId(repo) : undefined
  useEffect(() => {
    if (!repoId || !hostId) {
      return undefined
    }
    let cancelled = false
    getRuntimeRepoBaseRefDefault(hostId, repoId)
      .then((result) => {
        if (!cancelled) {
          setAnswer({ repoId, ref: result.defaultBaseRef })
        }
      })
      .catch(() => {
        if (!cancelled) {
          setAnswer({ repoId, ref: null })
        }
      })
    return () => {
      cancelled = true
    }
  }, [repoId, hostId])
  return answer !== null && answer.repoId === repoId ? answer.ref : null
}

function ChoiceField({
  label,
  value,
  unsetLabel,
  options,
  includeUnset,
  error,
  onChange
}: {
  label: string
  value: string | undefined
  unsetLabel: string
  options: readonly FieldOption<string>[]
  includeUnset: boolean
  error: string | undefined
  onChange: (next: string | undefined) => void
}): React.JSX.Element {
  const unset: FieldOption<string>[] =
    includeUnset || value === undefined ? [{ value: UNSET, label: unsetLabel }] : []
  return (
    <FieldRow label={label}>
      <OptionSelect
        value={value ?? UNSET}
        options={[...unset, ...withCurrentOption(options, value)]}
        ariaLabel={label}
        onChange={(next) => onChange(next === UNSET ? undefined : next)}
      />
      <FieldError message={error} />
    </FieldRow>
  )
}

const OTHER_BRANCH = '__other_branch__'

function BaseField({
  value,
  defaultRef,
  error,
  onChange
}: {
  value: string | undefined
  defaultRef: string | null
  error: string | undefined
  onChange: (next: string | undefined) => void
}): React.JSX.Element {
  const [typing, setTyping] = useState(false)
  const label = translate('issues.workflows.step.base', 'Base')
  const unsetLabel = defaultRef
    ? translate('issues.workflows.step.baseDefaultNamed', "The repo's default branch ({{ref}})", {
        ref: defaultRef
      })
    : translate('issues.workflows.step.basePlaceholder', "The repo's default branch")
  if (typing) {
    return (
      <TextField
        label={label}
        value={value ?? ''}
        placeholder={unsetLabel}
        error={error}
        onChange={onChange}
      />
    )
  }
  const options: FieldOption<string>[] = [
    ...withCurrentOption(defaultRef ? [{ value: defaultRef, label: defaultRef }] : [], value),
    { value: OTHER_BRANCH, label: translate('issues.workflows.step.baseOther', 'Another branch…') }
  ]
  return (
    <ChoiceField
      label={label}
      value={value}
      unsetLabel={unsetLabel}
      options={options}
      includeUnset
      error={error}
      onChange={(next) => {
        if (next === OTHER_BRANCH) {
          setTyping(true)
        } else {
          onChange(next)
        }
      }}
    />
  )
}

/** Pipeline, repo, base and orchestrator of a start-work step: selects over what the host has, plain text where it can't say. */
function StartWorkTargetFields({
  step,
  errors,
  onChange
}: {
  step: StartInRepoStep
  errors: FieldErrors
  onChange: (next: ActionStep) => void
}): React.JSX.Element {
  const scope = useContext(WorkflowHostScopeContext)
  const entries = usePipelineEntries(scope?.client)
  const repos = useAppStore((state) => state.repos)
  const settings = useAppStore((state) => state.settings)
  const projectKey = scope?.projectKey
  const projectRepos = useMemo(
    () =>
      projectKey
        ? repos.filter(
            (repo) =>
              repo.kind !== 'folder' && `project:${getProjectIdentityKey(repo)}` === projectKey
          )
        : [],
    [repos, projectKey]
  )
  const selectedRepo =
    projectRepos.find((repo) => repo.id === step.repo) ??
    (step.repo === undefined && projectRepos.length === 1 ? projectRepos[0] : null)
  const defaultRef = useDefaultBaseRef(selectedRepo)

  const detectionTarget: AgentDetectionTarget | undefined = !scope
    ? undefined
    : scope.client.kind === 'environment'
      ? { kind: 'runtime', environmentId: scope.client.environmentId }
      : { kind: 'local' }
  const { detectedIds } = useDetectedAgents(detectionTarget)

  const pipelineLabel = translate('issues.workflows.step.pipeline', 'Pipeline')
  const repoLabel = translate('issues.workflows.step.repo', 'Repo')
  const orchestratorLabel = translate('issues.workflows.step.orchestrator', 'Orchestrator')
  const set =
    (key: 'pipeline' | 'repo' | 'base' | 'orchestrator') =>
    (value: string | undefined): void =>
      onChange(withOptional(step, key, value))

  return (
    <>
      {entries ? (
        <ChoiceField
          label={pipelineLabel}
          value={step.pipeline}
          unsetLabel={translate(
            'issues.workflows.step.pipelinePlaceholder',
            "Default for the issue's kind"
          )}
          options={entries
            .filter((entry) => entry.valid)
            .map((entry) => ({ value: entry.id, label: entry.definition?.name ?? entry.id }))}
          includeUnset
          error={errors('pipeline')}
          onChange={set('pipeline')}
        />
      ) : (
        <TextField
          label={pipelineLabel}
          value={step.pipeline ?? ''}
          placeholder={translate(
            'issues.workflows.step.pipelinePlaceholder',
            "Default for the issue's kind"
          )}
          error={errors('pipeline')}
          onChange={set('pipeline')}
        />
      )}
      {projectRepos.length > 0 ? (
        <>
          <ChoiceField
            label={repoLabel}
            value={step.repo}
            unsetLabel={
              projectRepos.length === 1
                ? translate('issues.workflows.step.repoPlaceholder', "The project's only repo")
                : translate('issues.workflows.step.repoChoose', 'Choose a repo')
            }
            options={projectRepos.map((repo) => ({ value: repo.id, label: repo.displayName }))}
            includeUnset={projectRepos.length === 1}
            error={errors('repo')}
            onChange={set('repo')}
          />
          <BaseField
            value={step.base}
            defaultRef={defaultRef}
            error={errors('base')}
            onChange={set('base')}
          />
        </>
      ) : (
        <>
          <TextField
            label={repoLabel}
            value={step.repo ?? ''}
            placeholder={translate(
              'issues.workflows.step.repoPlaceholder',
              "The project's only repo"
            )}
            error={errors('repo')}
            onChange={set('repo')}
          />
          <TextField
            label={translate('issues.workflows.step.base', 'Base')}
            value={step.base ?? ''}
            placeholder={translate(
              'issues.workflows.step.basePlaceholder',
              "The repo's default branch"
            )}
            error={errors('base')}
            onChange={set('base')}
          />
        </>
      )}
      {detectedIds ? (
        <ChoiceField
          label={orchestratorLabel}
          value={step.orchestrator}
          unsetLabel={translate('issues.workflows.step.orchestratorPlaceholder', 'Project default')}
          options={detectedIds
            .filter((agent) => isTuiAgentEnabled(agent, settings?.disabledTuiAgents))
            .map((agent) => ({ value: agent, label: TUI_AGENT_DISPLAY_NAMES[agent] }))}
          includeUnset
          error={errors('orchestrator')}
          onChange={set('orchestrator')}
        />
      ) : (
        <TextField
          label={orchestratorLabel}
          value={step.orchestrator ?? ''}
          placeholder={translate(
            'issues.workflows.step.orchestratorPlaceholder',
            'Project default'
          )}
          error={errors('orchestrator')}
          onChange={set('orchestrator')}
        />
      )}
    </>
  )
}

/** Fields of a start-work step: which action, and what it needs. */
export function ActionFields({
  step,
  errors,
  onChange
}: {
  step: ActionStep
  errors: FieldErrors
  onChange: (next: ActionStep) => void
}): React.JSX.Element {
  const kindOptions = WORKFLOW_START_WORK_ACTIONS.map((value) => ({
    value,
    label: workflowKindLabel(value)
  }))
  return (
    <div className="space-y-4">
      <FieldRow label={translate('issues.workflows.step.actionType', 'Action')}>
        <ChoiceToggle
          value={step.action}
          options={kindOptions}
          ariaLabel={translate('issues.workflows.step.actionType', 'Action')}
          onChange={(kind) => onChange(actionTemplate(kind, step))}
        />
      </FieldRow>
      {step.action === 'worktree_run' || step.action === 'new_workstream' ? (
        <StartWorkTargetFields step={step} errors={errors} onChange={onChange} />
      ) : null}
      {step.action === 'feed_workstream' ? (
        <TextField
          label={translate('issues.workflows.step.workstream', 'Workstream')}
          value={step.workstream}
          error={errors('workstream')}
          onChange={(value) => onChange({ ...step, workstream: value ?? '' })}
        />
      ) : null}
      {step.action === 'hand_to_bot' ? (
        <TextField
          label={translate('issues.workflows.step.bot', 'Bot')}
          value={step.bot}
          error={errors('bot')}
          onChange={(value) => onChange({ ...step, bot: value ?? '' })}
        />
      ) : null}
      {step.action === 'feed_workstream' ? (
        <p className="text-2xs text-muted-foreground">
          {translate(
            'issues.workflows.step.feedAlwaysAsks',
            'Feeding a workstream always asks first, whatever the workflow default says.'
          )}
        </p>
      ) : (
        <FieldRow label={translate('issues.workflows.step.approval', 'Approval')}>
          <OptionSelect
            value={step.approval ?? UNSET}
            options={approvalOptions()}
            ariaLabel={translate('issues.workflows.step.approval', 'Approval')}
            onChange={(value) => onChange(withApproval(step, value))}
          />
        </FieldRow>
      )}
    </div>
  )
}

function waitKindOptions(): FieldOption<WorkflowWaitKind>[] {
  const labels: Record<WorkflowWaitKind, string> = {
    pr_merged: translate('issues.workflows.summary.waitPrMerged', 'PR merges'),
    branch_merged: translate('issues.workflows.summary.waitBranchMerged', 'Branch merges'),
    approval: translate('issues.workflows.summary.waitApproval', 'Approval'),
    days: translate('issues.workflows.step.waitDaysOption', 'Days pass')
  }
  return WORKFLOW_WAIT_KINDS.map((value) => ({ value, label: labels[value] }))
}

function withWaitKind(step: WaitStep, kind: WorkflowWaitKind): WaitStep {
  const next = { ...step, for: kind }
  if (kind === 'days') {
    next.days = step.days ?? DEFAULT_WAIT_DAYS
  } else {
    delete next.days
  }
  return next
}

/** Fields of a wait step: what it waits for and when it gives up. */
export function WaitFields({
  step,
  errors,
  onChange
}: {
  step: WaitStep
  errors: FieldErrors
  onChange: (next: WaitStep) => void
}): React.JSX.Element {
  return (
    <div className="space-y-4">
      <FieldRow label={translate('issues.workflows.step.waitFor', 'Wait for')}>
        <ChoiceToggle
          value={step.for}
          options={waitKindOptions()}
          ariaLabel={translate('issues.workflows.step.waitFor', 'Wait for')}
          onChange={(kind) => onChange(withWaitKind(step, kind))}
        />
      </FieldRow>
      {step.for === 'days' ? (
        <FieldRow label={translate('issues.workflows.step.waitDays', 'Days to wait')}>
          <WorkflowNumberInput
            value={step.days ?? DEFAULT_WAIT_DAYS}
            min={1}
            max={365}
            ariaLabel={translate('issues.workflows.step.waitDays', 'Days to wait')}
            onCommit={(days) => onChange({ ...step, days })}
          />
          <FieldError message={errors('wait.days') ?? errors('wait')} />
        </FieldRow>
      ) : null}
      <FieldRow
        label={translate('issues.workflows.step.timeout', 'Give up after')}
        hint={translate(
          'issues.workflows.step.timeoutHint',
          'A whole number of days or hours, like 7d or 12h. A timeout takes the Not met output.'
        )}
      >
        <Input
          value={step.timeout}
          aria-label={translate('issues.workflows.step.timeout', 'Give up after')}
          aria-invalid={errors('wait.timeout') ? true : undefined}
          className="h-8 w-28 text-xs"
          onChange={(event) => onChange({ ...step, timeout: event.target.value })}
        />
        <FieldError message={errors('wait.timeout')} />
      </FieldRow>
    </div>
  )
}
