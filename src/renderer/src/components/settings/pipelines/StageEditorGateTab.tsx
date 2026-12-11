import React from 'react'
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
import { EVIDENCE_GATE_CHECK_VALUES } from '../../../../../shared/fork-workstreams/workstream-pipeline-schema'
import type {
  EvidenceGateCheck,
  PipelineStage,
  PipelineValidationIssue,
  StageGate
} from '../../../../../shared/fork-workstreams/workstream-pipeline-types'
import { NumberField } from '../SettingsFormControls'

const GATE_KINDS: readonly { value: StageGate['kind']; label: string }[] = [
  {
    value: 'evidence',
    label: translate(
      'auto.components.settings.pipelines.StageEditorGateTab.46d9834fa3',
      'Evidence check'
    )
  },
  {
    value: 'approval',
    label: translate(
      'auto.components.settings.pipelines.StageEditorGateTab.18e5e2b0fe',
      'Your approval'
    )
  },
  {
    value: 'reviewer',
    label: translate(
      'auto.components.settings.pipelines.StageEditorGateTab.89e7cb90ec',
      'Reviewer verdict'
    )
  },
  {
    value: 'orchestrator',
    label: translate(
      'auto.components.settings.pipelines.StageEditorGateTab.7927d947be',
      "Orchestrator's word"
    )
  }
]

const EVIDENCE_CHECK_LABELS: Record<EvidenceGateCheck, string> = {
  'test-fails-now': 'Test fails now',
  'fails-at-base-passes-now': 'Fails at base, passes now',
  'tests-pass': 'Tests pass',
  'draft-pr-open': 'Draft PR open',
  shell: 'Custom shell command'
}

function compileRegexError(pattern: string | undefined): string | null {
  if (!pattern) {
    return null
  }
  try {
    new RegExp(pattern)
    return null
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
}

export function StageEditorGateTab({
  stage,
  issues,
  onChange
}: {
  stage: PipelineStage
  issues: readonly PipelineValidationIssue[]
  onChange: (nextStage: PipelineStage) => void
}): React.JSX.Element {
  const attemptsError =
    stage.gate.kind === 'evidence' &&
    !stage.rounds &&
    (stage.gate.attempts < 1 || stage.gate.attempts > 10 || !Number.isInteger(stage.gate.attempts))
      ? translate('settings.pipelines.gate.attemptsError', 'Must be 1–10')
      : (issues.find((issue) => issue.field === 'attempts')?.message ?? null)
  const regexError =
    stage.gate.kind === 'evidence'
      ? (compileRegexError(stage.gate.failedTestPattern) ??
        issues.find((issue) => issue.field === 'failedTestPattern')?.message ??
        null)
      : null
  const commandError = issues.find((issue) => issue.field === 'command')?.message ?? null

  return (
    <div className="space-y-4">
      <div className="space-y-1.5">
        <Label>{translate('settings.pipelines.gate.kind', 'Gate kind')}</Label>
        <Select
          value={stage.gate.kind}
          onValueChange={(value) => {
            if (value === 'evidence') {
              onChange({
                ...stage,
                gate: {
                  kind: 'evidence',
                  check: 'tests-pass',
                  command: '',
                  timeoutSeconds: 600,
                  attempts: 3
                }
              })
            } else if (value === 'approval' || value === 'reviewer' || value === 'orchestrator') {
              onChange({ ...stage, gate: { kind: value } })
            }
          }}
        >
          <SelectTrigger
            aria-label={translate('settings.pipelines.gate.kind', 'Gate kind')}
            className="w-full"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {GATE_KINDS.map((option) => (
              <SelectItem key={option.value} value={option.value}>
                {translate(`settings.pipelines.gate.kindOption.${option.value}`, option.label)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      {stage.gate.kind === 'evidence' ? (
        <>
          <div className="space-y-1.5">
            <Label>{translate('settings.pipelines.gate.check', 'Built-in check')}</Label>
            <Select
              value={stage.gate.check}
              onValueChange={(value) => {
                const matched = EVIDENCE_GATE_CHECK_VALUES.find((c) => c === value)
                if (matched && stage.gate.kind === 'evidence') {
                  onChange({ ...stage, gate: { ...stage.gate, check: matched } })
                }
              }}
            >
              <SelectTrigger
                aria-label={translate('settings.pipelines.gate.check', 'Built-in check')}
                className="w-full"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {EVIDENCE_GATE_CHECK_VALUES.map((check) => (
                  <SelectItem key={check} value={check}>
                    {translate(
                      `settings.pipelines.gate.checkOption.${check}`,
                      EVIDENCE_CHECK_LABELS[check]
                    )}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {stage.gate.check !== 'draft-pr-open' ? (
            <div className="space-y-1.5">
              <Label>{translate('settings.pipelines.gate.command', 'Command')}</Label>
              <Input
                aria-label={translate('settings.pipelines.gate.command', 'Command')}
                aria-invalid={commandError !== null}
                value={stage.gate.command ?? ''}
                placeholder={
                  stage.gate.check === 'shell' || stage.gate.check === 'tests-pass'
                    ? translate(
                        'auto.components.settings.pipelines.StageEditorGateTab.3d597ddbfe',
                        'pnpm test'
                      )
                    : translate(
                        'auto.components.settings.pipelines.StageEditorGateTab.0cfa90cf4b',
                        'Optional command override'
                      )
                }
                onChange={(event) => {
                  if (stage.gate.kind === 'evidence') {
                    onChange({
                      ...stage,
                      gate: {
                        ...stage.gate,
                        command: event.target.value.length > 0 ? event.target.value : undefined
                      }
                    })
                  }
                }}
              />
              {commandError ? (
                <p role="alert" className="text-xs text-destructive">
                  {commandError}
                </p>
              ) : null}
            </div>
          ) : null}
          <NumberField
            label={translate('settings.pipelines.gate.timeout', 'Timeout')}
            description={translate(
              'settings.pipelines.gate.timeoutDescription',
              'Maximum seconds per member check.'
            )}
            value={stage.gate.timeoutSeconds}
            defaultValue={600}
            min={1}
            integer
            suffix="s"
            onChange={(timeoutSeconds) => {
              if (stage.gate.kind === 'evidence') {
                onChange({ ...stage, gate: { ...stage.gate, timeoutSeconds } })
              }
            }}
          />
          <div className="space-y-1" data-invalid={attemptsError ? 'true' : undefined}>
            <NumberField
              label={translate('settings.pipelines.gate.attempts', 'Attempts before asking you')}
              description={translate(
                'settings.pipelines.gate.attemptsDescription',
                'Allowed gate retries (1–10).'
              )}
              value={stage.gate.attempts}
              defaultValue={3}
              min={0}
              max={99}
              integer
              disabled={stage.rounds !== null}
              disabledReason={translate(
                'settings.pipelines.gate.attemptsDisabledForRounds',
                'Rounds stages use the round cap instead.'
              )}
              onChange={(attempts) => {
                if (stage.gate.kind === 'evidence') {
                  onChange({ ...stage, gate: { ...stage.gate, attempts } })
                }
              }}
            />
            {attemptsError ? (
              <p role="alert" className="text-xs text-destructive">
                {attemptsError}
              </p>
            ) : null}
          </div>
          <div className="space-y-1.5">
            <Label>
              {translate('settings.pipelines.gate.failedTestPattern', 'Failed test pattern')}
            </Label>
            <Input
              aria-label={translate(
                'settings.pipelines.gate.failedTestPattern',
                'Failed test pattern'
              )}
              aria-invalid={regexError !== null}
              value={stage.gate.failedTestPattern ?? ''}
              placeholder={translate(
                'auto.components.settings.pipelines.StageEditorGateTab.777c2936af',
                'Optional regex (e.g. FAIL\\\\s+)'
              )}
              onChange={(event) => {
                if (stage.gate.kind === 'evidence') {
                  onChange({
                    ...stage,
                    gate: {
                      ...stage.gate,
                      failedTestPattern:
                        event.target.value.length > 0 ? event.target.value : undefined
                    }
                  })
                }
              }}
            />
            <p className="text-xs text-muted-foreground">
              {translate(
                'settings.pipelines.gate.failedTestPatternDescription',
                'Regex to identify a failing test run in custom runner output.'
              )}
            </p>
            {regexError ? (
              <p role="alert" className="text-xs text-destructive">
                {regexError}
              </p>
            ) : null}
          </div>
        </>
      ) : (
        <p className="text-xs text-muted-foreground">
          {stage.gate.kind === 'approval'
            ? translate(
                'settings.pipelines.gate.approvalDescription',
                'Becomes a decision in the workstream. The liaison may settle it from your standing rules unless the stage is required.'
              )
            : stage.gate.kind === 'reviewer'
              ? translate(
                  'settings.pipelines.gate.reviewerDescription',
                  'Passes when a check session that is not an author records PASS.'
                )
              : translate(
                  'settings.pipelines.gate.orchestratorDescription',
                  'Passes when the orchestrator asks to advance. Use for low-stakes stages only.'
                )}
        </p>
      )}
    </div>
  )
}
