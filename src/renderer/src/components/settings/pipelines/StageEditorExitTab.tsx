import React from 'react'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { translate } from '@/i18n/i18n'
import {
  SEVERITY_VALUES,
  type ReviewStageConfig
} from '../../../../../shared/fork-workstreams/pipeline-stage-kinds-types'
import type {
  PipelineStage,
  PipelineValidationIssue
} from '../../../../../shared/fork-workstreams/workstream-pipeline-types'
import { NumberField, SettingsSwitchRow } from '../SettingsFormControls'
import { PipelineCastField } from './PipelineCastField'

const THRESHOLD_OPTIONS = SEVERITY_VALUES.filter((value) => value !== 'CRITICAL')

export function StageEditorExitTab({
  stage,
  issues,
  onChange
}: {
  stage: PipelineStage
  issues: readonly PipelineValidationIssue[]
  onChange: (nextStage: PipelineStage) => void
}): React.JSX.Element | null {
  const config = stage.review
  if (!config) {
    return null
  }
  const update = (patch: Partial<ReviewStageConfig>): void =>
    onChange({ ...stage, review: { ...config, ...patch } })
  const capError = issues.find((issue) => issue.field === 'roundCap')?.message ?? null
  const generalIssues = issues.filter((issue) => issue.field !== 'roundCap')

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
      <div className="space-y-1.5">
        <Label>
          {translate('settings.pipelines.exit.threshold', 'Highest severity allowed open')}
        </Label>
        <Select
          value={config.threshold}
          onValueChange={(value) => {
            const matched = THRESHOLD_OPTIONS.find((option) => option === value)
            if (matched) {
              update({ threshold: matched })
            }
          }}
        >
          <SelectTrigger
            aria-label={translate(
              'settings.pipelines.exit.threshold',
              'Highest severity allowed open'
            )}
            className="w-full"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {THRESHOLD_OPTIONS.map((option) => (
              <SelectItem key={option} value={option}>
                {option}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <p className="text-xs text-muted-foreground">
          {translate(
            'settings.pipelines.exit.thresholdDescription',
            'Only a review round can pass the stage. A round that fixed something always gets another round.'
          )}
        </p>
      </div>
      <div className="space-y-1">
        <NumberField
          label={translate('settings.pipelines.exit.roundCap', 'Round cap')}
          description={translate(
            'settings.pipelines.exit.roundCapDescription',
            'At the cap with an accepted HIGH or CRITICAL open, the decision goes to you only.'
          )}
          value={config.roundCap}
          defaultValue={5}
          min={1}
          max={20}
          integer
          onChange={(roundCap) => update({ roundCap })}
        />
        {capError ? (
          <p role="alert" className="text-xs text-destructive">
            {capError}
          </p>
        ) : null}
      </div>
      <SettingsSwitchRow
        label={translate('settings.pipelines.exit.closure', 'Later rounds review the fix delta')}
        description={translate(
          'settings.pipelines.exit.closureDescription',
          'After the first round, lenses review only what the fixers changed.'
        )}
        checked={config.closureRounds}
        onChange={() => update({ closureRounds: !config.closureRounds })}
      />
      <div className="space-y-3 rounded-lg border border-border bg-muted/20 p-3">
        <h5 className="text-xs font-semibold text-foreground">
          {translate('settings.pipelines.exit.fixers', 'Fixers')}
        </h5>
        <PipelineCastField
          compact
          label={translate('settings.pipelines.exit.fixerCast', 'Fixer cast')}
          description={translate(
            'settings.pipelines.exit.fixerCastDescription',
            'Leave on the default to reuse the implementer cast.'
          )}
          cast={config.fixers.cast}
          onChange={(cast) => update({ fixers: { ...config.fixers, cast } })}
        />
        <NumberField
          label={translate('settings.pipelines.exit.fixerWidth', 'Max parallel fix packets')}
          value={config.fixers.width}
          defaultValue={4}
          min={1}
          max={8}
          integer
          onChange={(width) => update({ fixers: { ...config.fixers, width } })}
        />
      </div>
    </div>
  )
}
