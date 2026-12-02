import { translate } from '@/i18n/i18n'
import type { BrainstormAnswer } from '../../../../../shared/agent-session-brainstorm/brainstorm-events'
import type { BrainstormStep } from '../../../../../shared/agent-session-brainstorm/brainstorm-steps'

export type AnsweredQuestionLine = { prompt: string; value: string | null }

/** Each question of a batch with what the owner answered, or null where it was skipped. */
export function answeredQuestionLines(
  step: Extract<BrainstormStep, { kind: 'questions' }>,
  answer: Extract<BrainstormAnswer, { kind: 'questions' }> | undefined
): AnsweredQuestionLine[] {
  return step.questions.map((question) => {
    const given = answer?.answers[question.id]
    if (!given || given.skipped === true) {
      return { prompt: question.prompt, value: null }
    }
    const labels =
      question.type === 'text'
        ? []
        : (given.selected ?? []).map(
            (id) => question.options.find((option) => option.id === id)?.label ?? id
          )
    const parts = [...labels, given.other, given.text].filter(
      (part): part is string => typeof part === 'string' && part.trim() !== ''
    )
    return { prompt: question.prompt, value: parts.length > 0 ? parts.join(', ') : null }
  })
}

const VERDICT_WORDS = {
  'looks-right': () => translate('components.chat.brainstorm.verdictLooksRight', 'Looks right'),
  'needs-changes': () =>
    translate('components.chat.brainstorm.verdictNeedsChanges', 'Needs changes'),
  skip: () => translate('components.chat.brainstorm.verdictSkipReview', 'Skipped review')
} as const

function handOffWords(answer: Extract<BrainstormAnswer, { kind: 'hand-off' }>): string {
  const where =
    answer.where === 'worktree'
      ? translate('components.chat.brainstorm.whereWorktree', 'New worktree')
      : translate('components.chat.brainstorm.whereHere', 'Continue here')
  const process =
    answer.process === 'sdd'
      ? translate('components.chat.brainstorm.processSdd', 'SDD')
      : answer.process === 'executing-plans'
        ? translate('components.chat.brainstorm.processExecutingPlans', 'executing-plans')
        : translate('components.chat.brainstorm.processFromSpec', 'Implement from the spec')
  return `${where} · ${process}`
}

/** The one-line record of an answered step that its collapsed row shows after the title. */
export function summarizeStepAnswer(
  step: BrainstormStep,
  answer: BrainstormAnswer | undefined
): string {
  if (!answer) {
    return ''
  }
  switch (answer.kind) {
    case 'questions': {
      if (step.kind !== 'questions') {
        return ''
      }
      const lines = answeredQuestionLines(step, answer)
      const given = lines.flatMap((line) => (line.value === null ? [] : [line.value]))
      const skipped = lines.length - given.length
      const joined = given.join(', ')
      if (skipped === 0) {
        return joined
      }
      const note = translate('components.chat.brainstorm.skippedCount', '{{count}} skipped', {
        count: skipped
      })
      return joined === '' ? note : `${joined} · ${note}`
    }
    case 'approaches':
      return step.kind === 'approaches'
        ? (step.approaches.find((approach) => approach.id === answer.pick)?.title ?? answer.pick)
        : ''
    case 'mock-review':
    case 'design-section':
      return VERDICT_WORDS[answer.verdict]()
    case 'spec-review':
      return answer.verdict === 'sign-off'
        ? translate('components.chat.brainstorm.specSignedOff', 'Signed off')
        : translate('components.chat.brainstorm.specChangesRequested', 'Changes requested')
    case 'hand-off':
      return handOffWords(answer)
    case 'edit-card':
      return translate('components.chat.brainstorm.editReviewed', 'Change reviewed')
  }
}
