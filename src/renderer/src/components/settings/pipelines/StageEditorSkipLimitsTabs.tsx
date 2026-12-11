import React from 'react'
import { Plus, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { translate } from '@/i18n/i18n'
import { DEFAULT_STAGE_LIMITS } from '../../../../../shared/fork-workstreams/workstream-pipeline-schema'
import type {
  PipelineStage,
  PipelineValidationIssue,
  StageLimits,
  StageSkipCondition
} from '../../../../../shared/fork-workstreams/workstream-pipeline-types'
import { NumberField, SettingsSwitchRow } from '../SettingsFormControls'
import { getStableRowKey, replaceWithStableRowKey } from './stage-editor-row-keys'

const SKIP_CONDITION_KINDS: readonly { value: StageSkipCondition['kind']; label: string }[] = [
  {
    value: 'diff-lines-lt',
    label: translate(
      'auto.components.settings.pipelines.StageEditorSkipLimitsTabs.985c2e44fd',
      'Diff lines under'
    )
  },
  {
    value: 'changed-files-match',
    label: translate(
      'auto.components.settings.pipelines.StageEditorSkipLimitsTabs.c59c388c96',
      'Changed files match glob'
    )
  },
  {
    value: 'workspace-kind',
    label: translate(
      'auto.components.settings.pipelines.StageEditorSkipLimitsTabs.0d939ac52a',
      'Workspace kind is folder'
    )
  },
  {
    value: 'shell',
    label: translate(
      'auto.components.settings.pipelines.StageEditorSkipLimitsTabs.3a7c0ebdcf',
      'Shell command exits 0'
    )
  }
]

const LIMIT_FIELD_SPECS: readonly {
  key: keyof StageLimits
  label: string
  description: string
  defaultValue: number
  max?: number
  suffix?: string
}[] = [
  {
    key: 'softMinutes',
    label: translate(
      'auto.components.settings.pipelines.StageEditorSkipLimitsTabs.c4b12d34eb',
      'Soft limit (minutes)'
    ),
    description: translate(
      'auto.components.settings.pipelines.StageEditorSkipLimitsTabs.8890f0b621',
      'When Quirky tells the orchestrator a session is running long.'
    ),
    defaultValue: DEFAULT_STAGE_LIMITS.softMinutes,
    suffix: 'min'
  },
  {
    key: 'hardMinutes',
    label: translate(
      'auto.components.settings.pipelines.StageEditorSkipLimitsTabs.7ab019b252',
      'Hard limit (minutes)'
    ),
    description: translate(
      'auto.components.settings.pipelines.StageEditorSkipLimitsTabs.f75b5da307',
      'When Quirky interrupts the turn and asks you (must exceed soft limit).'
    ),
    defaultValue: DEFAULT_STAGE_LIMITS.hardMinutes,
    suffix: 'min'
  },
  {
    key: 'idleMinutes',
    label: translate(
      'auto.components.settings.pipelines.StageEditorSkipLimitsTabs.9a9e406a34',
      'Idle limit (minutes)'
    ),
    description: translate(
      'auto.components.settings.pipelines.StageEditorSkipLimitsTabs.82af164723',
      'Minutes of inactivity while working before notifying the orchestrator.'
    ),
    defaultValue: DEFAULT_STAGE_LIMITS.idleMinutes,
    suffix: 'min'
  },
  {
    key: 'noProgressMinutes',
    label: translate(
      'auto.components.settings.pipelines.StageEditorSkipLimitsTabs.f7c322b430',
      'No-progress window (minutes)'
    ),
    description: translate(
      'auto.components.settings.pipelines.StageEditorSkipLimitsTabs.7db6f49c79',
      'Minutes without a file change on editing roles.'
    ),
    defaultValue: DEFAULT_STAGE_LIMITS.noProgressMinutes,
    suffix: 'min'
  },
  {
    key: 'relaunches',
    label: translate(
      'auto.components.settings.pipelines.StageEditorSkipLimitsTabs.941d41ffa7',
      'Relaunches'
    ),
    description: translate(
      'auto.components.settings.pipelines.StageEditorSkipLimitsTabs.da720ba7be',
      'Automatic session relaunches after crash or stall (0–10).'
    ),
    defaultValue: DEFAULT_STAGE_LIMITS.relaunches,
    max: 99
  }
]

export function StageEditorSkipTab({
  stage,
  onChange
}: {
  stage: PipelineStage
  onChange: (nextStage: PipelineStage) => void
}): React.JSX.Element {
  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <Label>{translate('settings.pipelines.skip.conditions', 'Skip conditions')}</Label>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onClick={() =>
              onChange({
                ...stage,
                skipConditions: [...stage.skipConditions, { kind: 'diff-lines-lt', lines: 20 }]
              })
            }
          >
            <Plus className="size-3" />
            {translate('settings.pipelines.skip.addCondition', 'Add condition')}
          </Button>
        </div>
        {stage.skipConditions.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            {translate(
              'settings.pipelines.skip.noConditions',
              'No automatic skip conditions. The orchestrator can still request a skip as a decision.'
            )}
          </p>
        ) : (
          <div className="space-y-2">
            {stage.skipConditions.map((condition, idx) => (
              <div key={getStableRowKey(condition)} className="flex items-center gap-2">
                <Select
                  value={condition.kind}
                  onValueChange={(value) => {
                    const updated = [...stage.skipConditions]
                    if (value === 'diff-lines-lt') {
                      updated[idx] = replaceWithStableRowKey(condition, {
                        kind: 'diff-lines-lt',
                        lines: 20
                      })
                    } else if (value === 'changed-files-match') {
                      updated[idx] = replaceWithStableRowKey(condition, {
                        kind: 'changed-files-match',
                        glob: '**/*.md'
                      })
                    } else if (value === 'workspace-kind') {
                      updated[idx] = replaceWithStableRowKey(condition, {
                        kind: 'workspace-kind',
                        value: 'folder'
                      })
                    } else if (value === 'shell') {
                      updated[idx] = replaceWithStableRowKey(condition, {
                        kind: 'shell',
                        command: ''
                      })
                    }
                    onChange({ ...stage, skipConditions: updated })
                  }}
                >
                  <SelectTrigger
                    size="sm"
                    aria-label={translate(
                      'settings.pipelines.skip.conditionKind',
                      'Skip condition {{index}} kind',
                      { index: idx + 1 }
                    )}
                    className="h-8 w-[190px]"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {SKIP_CONDITION_KINDS.map((o) => (
                      <SelectItem key={o.value} value={o.value}>
                        {translate(`settings.pipelines.skip.kind.${o.value}`, o.label)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {condition.kind === 'diff-lines-lt' ? (
                  <Input
                    type="number"
                    min={1}
                    aria-label={translate(
                      'settings.pipelines.skip.lines',
                      'Skip condition {{index}} lines',
                      { index: idx + 1 }
                    )}
                    className="h-8 w-24"
                    value={condition.lines}
                    onChange={(event) => {
                      const lines = Number.parseInt(event.target.value, 10)
                      const updated = [...stage.skipConditions]
                      updated[idx] = replaceWithStableRowKey(condition, {
                        kind: 'diff-lines-lt',
                        lines: Number.isFinite(lines) ? lines : 0
                      })
                      onChange({ ...stage, skipConditions: updated })
                    }}
                  />
                ) : condition.kind === 'changed-files-match' ? (
                  <Input
                    aria-label={translate(
                      'settings.pipelines.skip.glob',
                      'Skip condition {{index}} glob',
                      { index: idx + 1 }
                    )}
                    className="h-8 flex-1"
                    value={condition.glob}
                    placeholder={translate(
                      'auto.components.settings.pipelines.StageEditorSkipLimitsTabs.f63c6c1899',
                      '**/*.md'
                    )}
                    onChange={(event) => {
                      const updated = [...stage.skipConditions]
                      updated[idx] = replaceWithStableRowKey(condition, {
                        kind: 'changed-files-match',
                        glob: event.target.value
                      })
                      onChange({ ...stage, skipConditions: updated })
                    }}
                  />
                ) : condition.kind === 'workspace-kind' ? (
                  <span className="flex-1 font-mono text-xs text-muted-foreground">
                    {translate(
                      'auto.components.settings.pipelines.StageEditorSkipLimitsTabs.2633959adf',
                      'folder'
                    )}
                  </span>
                ) : (
                  <Input
                    aria-label={translate(
                      'settings.pipelines.skip.command',
                      'Skip condition {{index}} command',
                      { index: idx + 1 }
                    )}
                    className="h-8 flex-1"
                    value={condition.command}
                    placeholder={translate(
                      'auto.components.settings.pipelines.StageEditorSkipLimitsTabs.f339030c51',
                      'git diff --quiet'
                    )}
                    onChange={(event) => {
                      const updated = [...stage.skipConditions]
                      updated[idx] = replaceWithStableRowKey(condition, {
                        kind: 'shell',
                        command: event.target.value
                      })
                      onChange({ ...stage, skipConditions: updated })
                    }}
                  />
                )}
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label={translate(
                    'settings.pipelines.skip.remove',
                    'Remove skip condition {{index}}',
                    { index: idx + 1 }
                  )}
                  onClick={() =>
                    onChange({
                      ...stage,
                      skipConditions: stage.skipConditions.filter((_, i) => i !== idx)
                    })
                  }
                >
                  <X className="size-3.5" />
                </Button>
              </div>
            ))}
          </div>
        )}
      </div>
      <SettingsSwitchRow
        label={translate('settings.pipelines.skip.required', 'Required stage')}
        description={translate(
          'settings.pipelines.skip.requiredDescription',
          'Only you can skip this stage or pass it without its gate.'
        )}
        checked={stage.required}
        onChange={() => onChange({ ...stage, required: !stage.required })}
      />
    </div>
  )
}

export function StageEditorLimitsTab({
  stage,
  issues,
  onChange
}: {
  stage: PipelineStage
  issues: readonly PipelineValidationIssue[]
  onChange: (nextStage: PipelineStage) => void
}): React.JSX.Element {
  return (
    <div className="space-y-3">
      {issues.length > 0 ? (
        <div
          role="alert"
          className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive"
        >
          {issues.map((i) => i.message).join(' ')}
        </div>
      ) : null}
      {LIMIT_FIELD_SPECS.map((spec) => (
        <NumberField
          key={spec.key}
          label={translate(`settings.pipelines.limits.${spec.key}`, spec.label)}
          description={translate(
            `settings.pipelines.limits.${spec.key}Description`,
            spec.description
          )}
          value={stage.limits[spec.key]}
          defaultValue={spec.defaultValue}
          min={0}
          max={spec.max}
          integer
          suffix={spec.suffix}
          onChange={(value) =>
            onChange({ ...stage, limits: { ...stage.limits, [spec.key]: value } })
          }
        />
      ))}
    </div>
  )
}
