import React from 'react'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { translate } from '@/i18n/i18n'
import type {
  PipelineStage,
  PipelineValidationIssue,
  RoundSide,
  StageRounds
} from '../../../../../shared/fork-workstreams/workstream-pipeline-types'
import { NumberField, SettingsSegmentedControl, SettingsSwitchRow } from '../SettingsFormControls'
import { PipelineCastField } from './PipelineCastField'
import { SkillCombobox } from './StageEditorSkillCombobox'

const ROUND_MODE_OPTIONS = [
  {
    value: 'check-then-fix' as const,
    label: translate(
      'auto.components.settings.pipelines.StageEditorRoundsTab.2e505b6ce8',
      'Check then fix'
    )
  },
  {
    value: 'single-agent' as const,
    label: translate(
      'auto.components.settings.pipelines.StageEditorRoundsTab.1e5fba98ba',
      'Single agent'
    )
  }
]

const EMPTY_ROUND_SIDE: RoundSide = { cast: null, skill: null, prompt: null }

function RoundSideEditor({
  title,
  subtitle,
  prefix,
  side,
  availableSkills,
  showContinueSession,
  continueSession,
  onChange,
  onContinueSessionToggle
}: {
  title: string
  subtitle: string
  prefix: string
  side: RoundSide
  availableSkills: readonly string[]
  showContinueSession?: boolean
  continueSession?: boolean
  onChange: (next: RoundSide) => void
  onContinueSessionToggle?: () => void
}): React.JSX.Element {
  return (
    <div className="space-y-3 rounded-lg border border-border bg-muted/20 p-3">
      <div className="flex items-baseline justify-between gap-2">
        <h5 className="text-xs font-semibold text-foreground">{title}</h5>
        <span className="text-2xs text-muted-foreground">{subtitle}</span>
      </div>
      <PipelineCastField
        compact
        label={translate(`settings.pipelines.rounds.${prefix}Cast`, `${title} cast`)}
        cast={side.cast}
        onChange={(cast) => onChange({ ...side, cast })}
      />
      <SkillCombobox
        label={translate(`settings.pipelines.rounds.${prefix}Skill`, `${title} skill`)}
        ariaLabel={translate(`settings.pipelines.rounds.${prefix}Skill`, `${title} skill`)}
        value={side.skill}
        availableSkills={availableSkills}
        onChange={(skill) => onChange({ ...side, skill })}
      />
      <div className="space-y-1.5">
        <Label>{translate(`settings.pipelines.rounds.${prefix}Prompt`, `${title} prompt`)}</Label>
        <Textarea
          variant="code"
          aria-label={translate(`settings.pipelines.rounds.${prefix}Prompt`, `${title} prompt`)}
          rows={3}
          value={side.prompt ?? ''}
          placeholder={translate(
            'settings.pipelines.rounds.promptPlaceholder',
            'Instructions for this role…'
          )}
          onChange={(event) =>
            onChange({ ...side, prompt: event.target.value.length > 0 ? event.target.value : null })
          }
        />
      </div>
      {showContinueSession && onContinueSessionToggle ? (
        <SettingsSwitchRow
          label={translate(
            'settings.pipelines.rounds.continueFixSession',
            'Continue previous fix session'
          )}
          description={translate(
            'settings.pipelines.rounds.continueFixSessionDescription',
            'Reuse the prior fix session when it uses the same agent.'
          )}
          checked={continueSession === true}
          onChange={onContinueSessionToggle}
        />
      ) : null}
    </div>
  )
}

export function StageEditorRoundsTab({
  stage,
  issues,
  availableSkills,
  onChange
}: {
  stage: PipelineStage
  issues: readonly PipelineValidationIssue[]
  availableSkills: readonly string[]
  onChange: (nextStage: PipelineStage) => void
}): React.JSX.Element {
  const roundsMaxError =
    stage.rounds &&
    (stage.rounds.max < 1 || stage.rounds.max > 10 || !Number.isInteger(stage.rounds.max))
      ? translate('settings.pipelines.rounds.maxError', 'Must be 1–10')
      : (issues.find((issue) => issue.field === 'max')?.message ?? null)

  const updateRounds = (nextRounds: StageRounds | null): void => {
    onChange({ ...stage, rounds: nextRounds })
  }

  const setRoundsMode = (mode: 'check-then-fix' | 'single-agent'): void => {
    if (!stage.rounds || stage.rounds.mode === mode) {
      return
    }
    if (mode === 'single-agent') {
      updateRounds({
        mode: 'single-agent',
        max: stage.rounds.max,
        stopOnNoProgress: stage.rounds.stopOnNoProgress,
        agent: stage.rounds.agent ??
          stage.rounds.check ?? { cast: stage.cast, skill: stage.skill, prompt: stage.prompt }
      })
      return
    }
    updateRounds({
      mode: 'check-then-fix',
      max: stage.rounds.max,
      stopOnNoProgress: stage.rounds.stopOnNoProgress,
      check: stage.rounds.check ??
        stage.rounds.agent ?? {
          cast: { primary: { kind: 'rule', rule: 'different-family' }, fallbacks: [] },
          skill: stage.skill,
          prompt: stage.prompt
        },
      fix: stage.rounds.fix ?? { ...EMPTY_ROUND_SIDE, continueSession: true }
    })
  }

  return (
    <div className="space-y-4">
      <SettingsSwitchRow
        label={translate('settings.pipelines.rounds.enable', 'Run in rounds')}
        description={translate(
          'settings.pipelines.rounds.enableDescription',
          'Repeat check-then-fix pairs or single-agent iterations up to the cap.'
        )}
        checked={stage.rounds !== null}
        onChange={() =>
          updateRounds(
            stage.rounds !== null
              ? null
              : {
                  mode: 'check-then-fix',
                  max: 3,
                  stopOnNoProgress: true,
                  check: {
                    cast: { primary: { kind: 'rule', rule: 'different-family' }, fallbacks: [] },
                    skill: stage.skill,
                    prompt: stage.prompt
                  },
                  fix: { ...EMPTY_ROUND_SIDE, continueSession: true }
                }
          )
        }
      />
      {stage.rounds !== null ? (
        <>
          {issues.length > 0 ? (
            <div
              role="alert"
              className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive"
            >
              {issues.map((i) => i.message).join(' ')}
            </div>
          ) : null}
          <div className="space-y-1.5">
            <Label>{translate('settings.pipelines.rounds.mode', 'Round mode')}</Label>
            <SettingsSegmentedControl
              ariaLabel={translate('settings.pipelines.rounds.mode', 'Round mode')}
              value={stage.rounds.mode}
              onChange={setRoundsMode}
              options={ROUND_MODE_OPTIONS}
              size="sm"
            />
          </div>
          <div className="space-y-1">
            <NumberField
              label={translate('settings.pipelines.rounds.max', 'Max rounds')}
              description={translate(
                'settings.pipelines.rounds.maxDescription',
                'Round cap (1–10).'
              )}
              value={stage.rounds.max}
              defaultValue={3}
              min={0}
              max={99}
              integer
              onChange={(max) => stage.rounds && updateRounds({ ...stage.rounds, max })}
            />
            {roundsMaxError ? (
              <p role="alert" className="text-xs text-destructive">
                {roundsMaxError}
              </p>
            ) : null}
          </div>
          <SettingsSwitchRow
            label={translate('settings.pipelines.rounds.stopOnNoProgress', 'Stop on no progress')}
            description={translate(
              'settings.pipelines.rounds.stopOnNoProgressDescription',
              'End rounds early when a round changes nothing or repeats the same findings.'
            )}
            checked={stage.rounds.stopOnNoProgress}
            onChange={() =>
              stage.rounds &&
              updateRounds({ ...stage.rounds, stopOnNoProgress: !stage.rounds.stopOnNoProgress })
            }
          />
          {stage.rounds.mode === 'check-then-fix' ? (
            <div className="space-y-3">
              <RoundSideEditor
                title={translate('settings.pipelines.rounds.checkTitle', 'Check')}
                subtitle={translate('settings.pipelines.rounds.checkSubtitle', 'finds issues')}
                prefix="check"
                side={stage.rounds.check ?? EMPTY_ROUND_SIDE}
                availableSkills={availableSkills}
                onChange={(check) => stage.rounds && updateRounds({ ...stage.rounds, check })}
              />
              <RoundSideEditor
                title={translate('settings.pipelines.rounds.fixTitle', 'Fix')}
                subtitle={translate('settings.pipelines.rounds.fixSubtitle', 'addresses findings')}
                prefix="fix"
                side={stage.rounds.fix ?? EMPTY_ROUND_SIDE}
                availableSkills={availableSkills}
                showContinueSession
                continueSession={stage.rounds.fix?.continueSession}
                onChange={(fix) =>
                  stage.rounds &&
                  updateRounds({
                    ...stage.rounds,
                    fix: { ...fix, continueSession: stage.rounds.fix?.continueSession }
                  })
                }
                onContinueSessionToggle={() =>
                  stage.rounds &&
                  updateRounds({
                    ...stage.rounds,
                    fix: {
                      ...(stage.rounds.fix ?? EMPTY_ROUND_SIDE),
                      continueSession: !(stage.rounds.fix?.continueSession ?? false)
                    }
                  })
                }
              />
            </div>
          ) : (
            <RoundSideEditor
              title={translate('settings.pipelines.rounds.agentTitle', 'Agent')}
              subtitle={translate('settings.pipelines.rounds.agentSubtitle', 'runs each round')}
              prefix="agent"
              side={stage.rounds.agent ?? EMPTY_ROUND_SIDE}
              availableSkills={availableSkills}
              onChange={(agent) => stage.rounds && updateRounds({ ...stage.rounds, agent })}
            />
          )}
        </>
      ) : null}
    </div>
  )
}
