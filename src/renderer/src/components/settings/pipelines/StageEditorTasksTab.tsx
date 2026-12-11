import React from 'react'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { translate } from '@/i18n/i18n'
import type {
  CiGateSpec,
  TaskGraphStageConfig
} from '../../../../../shared/fork-workstreams/pipeline-stage-kinds-types'
import type {
  PipelineStage,
  PipelineValidationIssue
} from '../../../../../shared/fork-workstreams/workstream-pipeline-types'
import { NumberField, SettingsSwitchRow } from '../SettingsFormControls'
import { PipelineCastField } from './PipelineCastField'

const DEFAULT_CI_GATE: CiGateSpec = { provider: 'github', workflow: '', inputs: {} }

const DEFAULT_FULL_SUITE_COMMAND = 'pnpm test'

function GateCommandInput({
  label,
  placeholder,
  value,
  onChange
}: {
  label: string
  placeholder?: string
  value: string | null
  onChange: (next: string | null) => void
}): React.JSX.Element {
  return (
    <div className="space-y-1.5">
      <Label>{label}</Label>
      <Input
        aria-label={label}
        value={value ?? ''}
        placeholder={placeholder}
        onChange={(event) => onChange(event.target.value.length > 0 ? event.target.value : null)}
      />
    </div>
  )
}

export function StageEditorTasksTab({
  stage,
  issues,
  onChange
}: {
  stage: PipelineStage
  issues: readonly PipelineValidationIssue[]
  onChange: (nextStage: PipelineStage) => void
}): React.JSX.Element | null {
  const config = stage.taskGraph
  if (!config) {
    return null
  }
  const update = (patch: Partial<TaskGraphStageConfig>): void =>
    onChange({ ...stage, taskGraph: { ...config, ...patch } })
  const updateGate = (patch: Partial<TaskGraphStageConfig['gate']>): void =>
    update({ gate: { ...config.gate, ...patch } })

  const runOnCi = config.gate.mergeGateCi !== null || config.gate.fullSuite.ci !== null
  const ciWorkflow = config.gate.mergeGateCi?.workflow ?? config.gate.fullSuite.ci?.workflow ?? ''
  const setCiWorkflow = (workflow: string): void =>
    updateGate({
      mergeGateCi: { ...DEFAULT_CI_GATE, ...config.gate.mergeGateCi, workflow },
      fullSuite: {
        ...config.gate.fullSuite,
        ci: { ...DEFAULT_CI_GATE, ...config.gate.fullSuite.ci, workflow }
      }
    })
  const toggleCi = (): void =>
    updateGate(
      runOnCi
        ? {
            mergeGateCi: null,
            fullSuite: { ...config.gate.fullSuite, ci: null, command: DEFAULT_FULL_SUITE_COMMAND }
          }
        : {
            mergeGateCi: { ...DEFAULT_CI_GATE },
            fullSuite: { ...config.gate.fullSuite, ci: { ...DEFAULT_CI_GATE }, command: null }
          }
    )

  const widthError = issues.find((issue) => issue.field === 'width')?.message ?? null
  const generalIssues = issues.filter((issue) => issue.field !== 'width')

  return (
    <div className="space-y-4">
      {generalIssues.length > 0 ? (
        <div
          role="alert"
          className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive"
        >
          {generalIssues.map((i) => i.message).join(' ')}
        </div>
      ) : null}
      <div className="space-y-1">
        <NumberField
          label={translate('settings.pipelines.tasks.width', 'Max parallel implementers')}
          description={translate(
            'settings.pipelines.tasks.widthDescription',
            'Tasks running at once, each in its own worktree (1–8).'
          )}
          value={config.width}
          defaultValue={4}
          min={1}
          max={8}
          integer
          onChange={(width) => update({ width })}
        />
        {widthError ? (
          <p role="alert" className="text-xs text-destructive">
            {widthError}
          </p>
        ) : null}
      </div>
      <SettingsSwitchRow
        label={translate('settings.pipelines.tasks.requireApproval', 'Require graph approval')}
        description={translate(
          'settings.pipelines.tasks.requireApprovalDescription',
          'You approve the submitted task graph before any task starts.'
        )}
        checked={config.requireGraphApproval}
        onChange={() => update({ requireGraphApproval: !config.requireGraphApproval })}
      />
      <PipelineCastField
        label={translate('settings.pipelines.tasks.implementerCast', 'Implementer cast')}
        description={translate(
          'settings.pipelines.tasks.implementerCastDescription',
          'Agent, model and effort for task workers, or a rule with ordered fallbacks.'
        )}
        cast={config.implementerCast}
        onChange={(implementerCast) => update({ implementerCast })}
      />
      <div className="space-y-3 rounded-lg border border-border bg-muted/20 p-3">
        <h5 className="text-xs font-semibold text-foreground">
          {translate('settings.pipelines.tasks.gateCommands', 'Gate commands')}
        </h5>
        <GateCommandInput
          label={translate('settings.pipelines.tasks.build', 'Build')}
          value={config.gate.build}
          onChange={(build) => updateGate({ build })}
        />
        <GateCommandInput
          label={translate('settings.pipelines.tasks.targetedTest', 'Targeted test command')}
          value={config.gate.targetedTest}
          onChange={(targetedTest) => updateGate({ targetedTest })}
        />
        <GateCommandInput
          label={translate('settings.pipelines.tasks.testGlob', 'Test file glob')}
          value={config.gate.testGlob}
          onChange={(testGlob) => updateGate({ testGlob })}
        />
        {runOnCi ? null : (
          <GateCommandInput
            label={translate('settings.pipelines.tasks.fullSuite', 'Full suite (final gate)')}
            value={config.gate.fullSuite.command}
            onChange={(command) => updateGate({ fullSuite: { ...config.gate.fullSuite, command } })}
          />
        )}
        <SettingsSwitchRow
          label={translate('settings.pipelines.tasks.runOnCi', 'Run gates on CI')}
          description={translate(
            'settings.pipelines.tasks.runOnCiDescription',
            'Quirky pushes the integration branch and waits on the PR checks instead of running locally.'
          )}
          checked={runOnCi}
          onChange={toggleCi}
        />
        {runOnCi ? (
          <GateCommandInput
            label={translate('settings.pipelines.tasks.ciWorkflow', 'CI workflow')}
            placeholder="ci.yml"
            value={ciWorkflow}
            onChange={(workflow) => setCiWorkflow(workflow ?? '')}
          />
        ) : null}
      </div>
    </div>
  )
}
