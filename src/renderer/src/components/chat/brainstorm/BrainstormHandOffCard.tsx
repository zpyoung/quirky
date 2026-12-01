import { useMemo, useState } from 'react'
import { z } from 'zod'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import type { BrainstormAnswer } from '../../../../../shared/agent-session-brainstorm/brainstorm-events'
import type { BrainstormStepOf } from '../../../../../shared/agent-session-brainstorm/brainstorm-steps'
import { BrainstormCardFrame } from './BrainstormCardFrame'
import { BrainstormChoiceList, type BrainstormChoice } from './BrainstormChoiceList'
import { useRequiredBrainstormEnv } from './brainstorm-env'
import { useBrainstormDraft } from './use-brainstorm-draft'

type HandOffAnswer = Extract<BrainstormAnswer, { kind: 'hand-off' }>
type HandOffDraft = { where?: HandOffAnswer['where']; process?: HandOffAnswer['process'] }

const HandOffDraftSchema = z.object({
  where: z.enum(['worktree', 'here']).optional(),
  process: z.enum(['sdd', 'executing-plans', 'from-spec']).optional()
})

function parseDraft(raw: unknown): HandOffDraft | null {
  const parsed = HandOffDraftSchema.safeParse(raw)
  return parsed.success ? parsed.data : null
}

/** Where implementation can happen: a new worktree needs a git workspace, this chat always works. */
export function handOffWhereChoices(
  workspaceKind: 'git' | 'folder'
): BrainstormChoice<HandOffAnswer['where']>[] {
  const here: BrainstormChoice<'here'> = {
    id: 'here',
    label: translate('components.chat.brainstorm.whereHere', 'Continue here'),
    description: translate(
      'components.chat.brainstorm.whereHereDescription',
      'Read-only lifts and this agent starts implementing in this workspace.'
    )
  }
  if (workspaceKind === 'folder') {
    return [here]
  }
  return [
    {
      id: 'worktree',
      label: translate('components.chat.brainstorm.whereWorktree', 'New worktree'),
      description: translate(
        'components.chat.brainstorm.whereWorktreeDescription',
        'Quirky creates a worktree and starts the agent on the spec. This chat stays as the record.'
      ),
      recommended: true
    },
    here
  ]
}

/** What the agent follows: quirk's processes only where the agent has quirk installed. */
export function handOffProcessChoices(
  agentHasQuirk: boolean
): BrainstormChoice<HandOffAnswer['process']>[] {
  if (!agentHasQuirk) {
    return [
      {
        id: 'from-spec',
        label: translate('components.chat.brainstorm.processFromSpec', 'Implement from the spec'),
        description: translate(
          'components.chat.brainstorm.processFromSpecDescription',
          'The agent reads the spec and builds it.'
        ),
        recommended: true
      }
    ]
  }
  return [
    {
      id: 'sdd',
      label: translate('components.chat.brainstorm.processSdd', 'SDD'),
      description: translate(
        'components.chat.brainstorm.processSddDescription',
        'Subagent-driven development: one subagent per task, reviewed between tasks.'
      ),
      recommended: true
    },
    {
      id: 'executing-plans',
      label: translate('components.chat.brainstorm.processExecutingPlans', 'executing-plans'),
      description: translate(
        'components.chat.brainstorm.processExecutingPlansDescription',
        'One session works through a written plan step by step.'
      )
    }
  ]
}

function pickedOrDefault<T extends string>(
  value: T | undefined,
  choices: readonly BrainstormChoice<T>[]
): T | null {
  const found = choices.find((choice) => choice.id === value)
  const fallback = choices.find((choice) => choice.recommended) ?? choices[0]
  return (found ?? fallback)?.id ?? null
}

/** The hand-off: where implementation happens and which process it follows. */
export function BrainstormHandOffCard({
  stepId,
  step
}: {
  stepId: string
  step: BrainstormStepOf<'hand-off'>
}): React.JSX.Element {
  const { actions, state } = useRequiredBrainstormEnv()
  const draft = useBrainstormDraft<HandOffDraft>(stepId, 'hand-off', {}, parseDraft)
  const [submitting, setSubmitting] = useState(false)
  const whereChoices = useMemo(
    () => handOffWhereChoices(state?.workspaceKind ?? 'git'),
    [state?.workspaceKind]
  )
  const processChoices = useMemo(
    () => handOffProcessChoices(state?.agentHasQuirk === true),
    [state?.agentHasQuirk]
  )
  const where = pickedOrDefault(draft.value.where, whereChoices)
  const process = pickedOrDefault(draft.value.process, processChoices)
  const start = (): void => {
    if (where === null || process === null) {
      return
    }
    setSubmitting(true)
    draft.discard()
    void actions
      .submit(stepId, { kind: 'hand-off', where, process })
      .finally(() => setSubmitting(false))
  }
  return (
    <BrainstormCardFrame
      stepId={stepId}
      title={translate(
        'components.chat.brainstorm.handOffTitle',
        'Where should implementation happen?'
      )}
      {...(step.intro_md === undefined ? {} : { introMd: step.intro_md })}
      footer={
        <>
          <span />
          <Button type="button" size="sm" disabled={submitting} onClick={start}>
            {translate('components.chat.brainstorm.handOffStart', 'Start implementation')}
          </Button>
        </>
      }
    >
      <BrainstormChoiceList
        label={translate('components.chat.brainstorm.handOffWhere', 'Where')}
        choices={whereChoices}
        value={where}
        disabled={submitting}
        onChange={(id) => draft.update({ ...draft.value, where: id })}
      />
      <p className="text-xs font-medium text-muted-foreground">
        {translate('components.chat.brainstorm.handOffProcessHeading', 'How the agent works')}
      </p>
      <BrainstormChoiceList
        label={translate('components.chat.brainstorm.handOffProcess', 'Process')}
        choices={processChoices}
        value={process}
        disabled={submitting}
        onChange={(id) => draft.update({ ...draft.value, process: id })}
      />
    </BrainstormCardFrame>
  )
}
