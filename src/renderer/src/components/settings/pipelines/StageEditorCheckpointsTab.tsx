import React from 'react'
import { translate } from '@/i18n/i18n'
import type {
  LensSpec,
  TaskGraphStageConfig
} from '../../../../../shared/fork-workstreams/pipeline-stage-kinds-types'
import type {
  PipelineStage,
  PipelineValidationIssue
} from '../../../../../shared/fork-workstreams/workstream-pipeline-types'
import { NumberField, SettingsSwitchRow } from '../SettingsFormControls'
import { LensListEditor } from './LensListEditor'

export function StageEditorCheckpointsTab({
  stage,
  issues,
  availableSkills,
  onChange
}: {
  stage: PipelineStage
  issues: readonly PipelineValidationIssue[]
  availableSkills: readonly string[]
  onChange: (nextStage: PipelineStage) => void
}): React.JSX.Element | null {
  const config = stage.taskGraph
  if (!config) {
    return null
  }
  const update = (patch: Partial<TaskGraphStageConfig['checkpoints']>): void =>
    onChange({
      ...stage,
      taskGraph: { ...config, checkpoints: { ...config.checkpoints, ...patch } }
    })
  const maxOpenError = issues.find((issue) => issue.field === 'maxOpen')?.message ?? null
  const generalIssues = issues.filter((issue) => issue.field !== 'maxOpen')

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
      <SettingsSwitchRow
        label={translate('settings.pipelines.checkpoints.enabled', 'Checkpoints')}
        description={translate(
          'settings.pipelines.checkpoints.enabledDescription',
          'A checkpoint opens when a merged task has dependents. It runs one review round and holds dependents’ merges until it closes.'
        )}
        checked={config.checkpoints.enabled}
        onChange={() => update({ enabled: !config.checkpoints.enabled })}
      />
      {config.checkpoints.enabled ? (
        <>
          <div className="space-y-1">
            <NumberField
              label={translate('settings.pipelines.checkpoints.maxOpen', 'Max open at once')}
              value={config.checkpoints.maxOpen}
              defaultValue={2}
              min={1}
              max={8}
              integer
              onChange={(maxOpen) => update({ maxOpen })}
            />
            {maxOpenError ? (
              <p role="alert" className="text-xs text-destructive">
                {maxOpenError}
              </p>
            ) : null}
          </div>
          <div className="space-y-2">
            <h5 className="text-xs font-semibold text-foreground">
              {translate('settings.pipelines.checkpoints.lenses', 'Checkpoint lenses')}
            </h5>
            <LensListEditor
              lenses={config.checkpoints.lenses}
              availableSkills={availableSkills}
              onChange={(lenses: LensSpec[]) => update({ lenses })}
            />
          </div>
        </>
      ) : null}
    </div>
  )
}
