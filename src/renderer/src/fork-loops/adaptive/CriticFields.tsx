import { useId } from 'react'
import { launchPickerModels } from '@/components/agent/agent-launch-picker-models'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { translate } from '@/i18n/i18n'
import { getAgentLabel } from '@/lib/agent-catalog'
import { CheckboxField, SelectField, TextField } from '../LoopSetupAdvancedFields'
import { createCriticDraft, type AgentPlanDraft, type CriticDraft } from './agent-plan-draft'
import type { AdaptiveFieldError } from './adaptive-draft-state'

type BuilderModel = { agent: string | null; model?: string }

/** Known only when both say which model they use; a terminal agent's default isn't known here. */
function isBuilderModel(
  { agent, model }: CriticDraft,
  main: BuilderModel,
  { members }: AgentPlanDraft
): boolean {
  return (
    model !== '' &&
    [main, ...members].some((builder) => builder.agent === agent && builder.model === model)
  )
}

/** A separate agent that reads the finished work and can send it back. */
export function CriticFields({
  draft: plan,
  errors,
  update,
  idPrefix,
  isFolderWorkspace,
  main
}: {
  isFolderWorkspace: boolean
  /** The agent the loop starts with. */
  main: BuilderModel
  draft: AgentPlanDraft
  errors: ReadonlySet<AdaptiveFieldError>
  update: (patch: Partial<AgentPlanDraft>) => void
  idPrefix: string
}): React.JSX.Element {
  const id = useId()
  const { critic } = plan
  const label = translate('fork.loops.adaptive.agents.critic.label', 'Independent critic')
  const change = (patch: Partial<CriticDraft>): void =>
    update({ critic: critic && { ...critic, ...patch } })
  const models = critic
    ? launchPickerModels(critic.agent).map(({ id, label }) => ({ id, label }))
    : []
  const isListed = models.some((model) => model.id === critic?.model)
  return (
    <section aria-label={label} className="space-y-3">
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-3">
          <Label htmlFor={id}>{label}</Label>
          <Switch
            id={id}
            aria-describedby={`${id}-hint`}
            checked={critic !== null}
            onCheckedChange={(checked) =>
              update({ critic: checked ? createCriticDraft(isFolderWorkspace) : null })
            }
          />
        </div>
        <p id={`${id}-hint`} className="text-xs text-muted-foreground">
          {translate(
            'fork.loops.adaptive.agents.critic.hint',
            "Reviews the work once the loop's checks pass. It sees the requirements, what you choose here and open findings, not the agent's chat. It can send work back, but it can't approve anything."
          )}
        </p>
      </div>
      {critic === null ? null : (
        <>
          <SelectField
            label={translate('fork.loops.adaptive.agents.critic.model', '{{agent}} model', {
              agent: getAgentLabel(critic.agent)
            })}
            placeholder={translate(
              'fork.loops.adaptive.agents.critic.modelPlaceholder',
              'Choose a model'
            )}
            value={critic.model}
            options={[
              ...models.map((model) => ({ value: model.id, label: model.label })),
              ...(critic.model === '' || isListed
                ? []
                : [{ value: critic.model, label: critic.model }])
            ]}
            error={
              errors.has('criticModel')
                ? translate(
                    'fork.loops.adaptive.agents.critic.modelError',
                    'Choose the model that reviews the work.'
                  )
                : undefined
            }
            onChange={(model) => change({ model })}
          />
          {isBuilderModel(critic, main, plan) ? (
            <p className="text-xs text-muted-foreground">
              {translate(
                'fork.loops.adaptive.agents.critic.sameModel',
                "An agent of this loop uses the same model. The critic starts without that agent's session, but may share its blind spots."
              )}
            </p>
          ) : null}
          <fieldset className="space-y-2">
            <legend className="text-sm font-medium">
              {translate('fork.loops.adaptive.agents.critic.evidence', 'What the critic reads')}
            </legend>
            {isFolderWorkspace && !critic.readsChanges ? null : (
              <CheckboxField
                id={`${idPrefix}-critic-changes`}
                label={translate('fork.loops.adaptive.rubric.source.diff', 'The changes')}
                checked={critic.readsChanges}
                onChange={(readsChanges) => change({ readsChanges })}
              />
            )}
            <CheckboxField
              id={`${idPrefix}-critic-checks`}
              label={translate(
                'fork.loops.adaptive.rubric.source.testReport',
                'Output of the checks'
              )}
              checked={critic.readsCheckOutput}
              onChange={(readsCheckOutput) => change({ readsCheckOutput })}
            />
            <TextField
              id={`${idPrefix}-critic-files`}
              rows={2}
              label={translate('fork.loops.adaptive.agents.critic.files', 'Files')}
              hint={
                isFolderWorkspace
                  ? translate(
                      'fork.loops.adaptive.agents.critic.filesFolderHint',
                      'One path per line. A folder has no history, so the critic only sees the files you name.'
                    )
                  : translate(
                      'fork.loops.adaptive.agents.critic.filesHint',
                      'One path per line, inside the workspace.'
                    )
              }
              value={critic.files}
              error={
                errors.has('criticEvidence')
                  ? translate(
                      'fork.loops.adaptive.agents.critic.evidenceError',
                      'Choose 1 to 8 things to read, with each file named by its path inside the workspace.'
                    )
                  : undefined
              }
              onChange={(files) => change({ files })}
            />
          </fieldset>
          <TextField
            inputMode="numeric"
            id={`${idPrefix}-critic-rounds`}
            label={translate('fork.loops.adaptive.agents.critic.rounds', 'Most review rounds')}
            hint={translate(
              'fork.loops.adaptive.agents.critic.roundsHint',
              'The loop pauses if the critic still has open findings after these.'
            )}
            value={critic.maxRounds}
            error={
              errors.has('criticRounds')
                ? translate(
                    'fork.loops.adaptive.agents.critic.roundsError',
                    'Enter a whole number from 1 to 10.'
                  )
                : undefined
            }
            onChange={(maxRounds) => change({ maxRounds })}
          />
        </>
      )}
    </section>
  )
}
