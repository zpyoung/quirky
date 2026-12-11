import { agentSessionFailureFact } from '../../../shared/agent-session-failure'
import {
  isNewerApprovalSubject,
  isPlanApprovalSubject
} from '../../../shared/agent-session-approval-subject'
import { isSingleUseApprovalOption } from '../../../shared/agent-session-approval-scope'
import { agentSessionFailureWords } from '../../../shared/agent-session-failure-words'
import { parseAgentJournalItemKey } from '../../../shared/agent-session-journal-item-key'
import {
  agentSessionPromptQuestions,
  isValidAgentSessionQuestionAnswers,
  legacyAgentSessionQuestionAnswers,
  legacyAgentSessionSelectedOptionId,
  type AgentSessionPromptResponse,
  type AgentSessionQuestionAnswer
} from '../../../shared/agent-session-question-answer'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalApprovalItem,
  type AgentJournalQuestionItem,
  type AgentJournalResolution
} from '../../../shared/agent-session-journal-types'
import {
  refuse,
  type AgentSessionPromptResult,
  type AgentSessionRefusalReason
} from '../../../shared/agent-session-wire'
import {
  AgentSessionPromptAnswerRejectedError,
  AgentSessionPromptUnavailableError
} from './structured-agent-session-adapter'
import type { CommandReceiptResult } from '../agent-session-journal/command-receipt-schema'
import type { JournalRow } from '../agent-session-journal/journal-row-schema'
import { settledPrompt, validatePendingPrompt } from './structured-agent-session-prompt-state'
import { contextStructuredAgentSessionCurrentWork } from './structured-agent-session-current-work'
import type { AgentSessionTurnContext, TurnOutcome } from './structured-agent-session-turns'
import { answerHostQuestion } from '../consult/host-question-prompts'
import { isHostOwnedQuestion } from '../consult/consult-budget'

export type AgentSessionPromptRequest = {
  itemId: string
  expectedRevision: number
  kind: 'approval' | 'question'
  /** A decision id; or, from a client that predates `answers`, a question answer packed into one id. */
  optionId?: string
  answers?: AgentSessionQuestionAnswer[]
  /** Host-local: a Needs you row is bound to the journal in which it was shown. */
  expectedEpoch?: string
  /** Host-local: a phone may allow or refuse the current tool request only. */
  singleUseApproval?: true
  canCommit?: () => boolean
  /** Host-local: the coordinator transport reports delivery only after the adapter answers. */
  onProviderAnswer?: () => void
}

function invalid(
  reason: AgentSessionRefusalReason<'agent_session_operation_invalid'>,
  message: string
): TurnOutcome<never> {
  return { ok: false, refusal: refuse('agent_session_operation_invalid', { reason }, message) }
}

/** The one place a client's choice is read; an answer an older client packed into `optionId` is unpacked here, once. */
function readPromptChoice(
  prompt: AgentJournalApprovalItem | AgentJournalQuestionItem,
  input: AgentSessionPromptRequest
): { response: AgentSessionPromptResponse; selectedOptionId: string } | null {
  if (prompt.kind === 'approval') {
    const optionId = input.optionId
    return optionId !== undefined && prompt.options.some((option) => option.id === optionId)
      ? { response: { kind: 'option', optionId }, selectedOptionId: optionId }
      : null
  }
  const answers =
    input.answers ??
    (input.optionId === undefined
      ? null
      : legacyAgentSessionQuestionAnswers(prompt, input.optionId))
  if (
    !answers ||
    !isValidAgentSessionQuestionAnswers(agentSessionPromptQuestions(prompt), answers)
  ) {
    return null
  }
  const selectedOptionId = legacyAgentSessionSelectedOptionId(prompt, answers)
  return selectedOptionId === null
    ? null
    : { response: { kind: 'answers', answers }, selectedOptionId }
}

/** The item is already resolved with the choice this request makes: the answer holds, so say so. */
function resolvedWithSameChoice(
  ctx: AgentSessionTurnContext,
  input: AgentSessionPromptRequest
): AgentSessionPromptResult | null {
  const settled = settledPrompt(ctx, input.itemId)
  if (settled?.prompt.kind !== input.kind || settled.prompt.resolution.state !== 'resolved') {
    return null
  }
  const { item, prompt } = settled
  const choice = readPromptChoice(prompt, input)
  return choice?.selectedOptionId === prompt.resolution.selectedOptionId
    ? { itemId: item.itemId, revision: item.revision, resolution: prompt.resolution }
    : null
}

export async function performPrompt(
  ctx: AgentSessionTurnContext,
  input: AgentSessionPromptRequest
): Promise<TurnOutcome<AgentSessionPromptResult>> {
  if (input.expectedEpoch !== undefined && ctx.journal.cursor().epoch !== input.expectedEpoch) {
    return invalid('promptGone', 'That prompt is no longer waiting.')
  }
  const validated = validatePendingPrompt(ctx, input)
  if (!validated.ok) {
    if (input.expectedEpoch !== undefined || input.singleUseApproval) {
      return validated
    }
    // A re-click after a lost reply is a new operation; the prompt's state answers it.
    const held = resolvedWithSameChoice(ctx, input)
    return held ? { ok: true, value: held } : validated
  }
  const { prompt } = validated
  // A phone cannot approve a scope change or subject its UI cannot show.
  if (
    input.singleUseApproval &&
    prompt.kind === 'approval' &&
    (isNewerApprovalSubject(prompt.subject) ||
      !prompt.options.some(
        (option) => option.id === input.optionId && isSingleUseApprovalOption(option)
      ))
  ) {
    return invalid('optionRejected', 'On your phone, you can only decide this request once.')
  }
  if (isHostOwnedQuestion(ctx.sessionId, input.itemId)) {
    return answerHostOwnedPrompt(ctx, input, prompt)
  }
  const work = contextStructuredAgentSessionCurrentWork(ctx)
  if (!work.isCurrentItem(input.itemId)) {
    // The agent that asked has ended: an answer would reach whichever agent runs now, or none.
    return invalid(
      'promptOwnerEnded',
      `Item ${input.itemId} was raised by an agent that has ended.`
    )
  }
  const choice = readPromptChoice(prompt, input)
  if (!choice) {
    return invalid(
      'optionRejected',
      input.optionId !== undefined
        ? `Option ${input.optionId} is not offered by item ${input.itemId}.`
        : `The answers do not match the questions on item ${input.itemId}.`
    )
  }
  const { response } = choice
  const identity = parseAgentJournalItemKey(input.itemId)
  if (!identity) {
    return invalid('requestMalformed', `Item id ${input.itemId} is not a well-formed item key.`)
  }

  const resolution: AgentJournalResolution = {
    state: 'resolved',
    selectedOptionId: choice.selectedOptionId,
    ...(response.kind === 'answers' ? { answers: response.answers } : {}),
    resolvedBy: ctx.resolvedBy,
    resolvedAt: ctx.now()
  }
  const committed: { item?: Awaited<ReturnType<typeof ctx.journal.appendItem>> } = {}
  try {
    await ctx.adapter.answerPrompt({
      sessionId: ctx.sessionId,
      itemId: input.itemId,
      kind: input.kind,
      response,
      fence: ctx.fence,
      canDeliver: input.onProviderAnswer ? input.canCommit : undefined,
      commit: async () => {
        if (input.canCommit && !input.canCommit()) {
          throw new AgentSessionPromptUnavailableError(input.itemId)
        }
        committed.item = await ctx.journal.appendItem(
          identity,
          { ...prompt, resolution },
          // A revision: the prompt keeps the turn it was raised in.
          { fence: ctx.fence, turnScope: work.turnScope() },
          // The answer's identity commits here, before the adapter tells the provider.
          ctx.operationReceipt
        )
      }
    })
    input.onProviderAnswer?.()
  } catch (error) {
    if (!committed.item && error instanceof AgentSessionPromptUnavailableError) {
      return invalid('promptGone', error.message)
    }
    if (!committed.item && error instanceof AgentSessionPromptAnswerRejectedError) {
      return invalid('optionRejected', error.message)
    }
    if (!committed.item) {
      throw error
    }
    // The adapter's error is Quirky's; the row says only what the user needs to know.
    await ctx.journal.appendItem(
      { provider: 'quirky', clientMessageId: `${input.itemId}#delivery` },
      {
        kind: 'status',
        ...agentSessionFailureWords(agentSessionFailureFact('answerUnconfirmed'), {
          surface: 'row'
        })
      },
      { fence: ctx.fence, turnScope: contextStructuredAgentSessionCurrentWork(ctx).turnScope() }
    )
  }
  const appended = committed.item
  if (!appended) {
    throw new Error(`Provider adapter did not commit prompt ${input.itemId}.`)
  }
  if (
    ctx.agent === 'claude' &&
    prompt.kind === 'approval' &&
    isPlanApprovalSubject(prompt.subject)
  ) {
    const current = ctx.persistedOptions?.interactionMode
    const mode =
      choice.selectedOptionId === 'deny'
        ? 'plan'
        : current === 'plan' &&
            (choice.selectedOptionId === 'allow' || choice.selectedOptionId === 'allowForSession')
          ? 'default'
          : undefined
    if (mode && mode !== current) {
      try {
        await ctx.persistOptions({ ...ctx.persistedOptions, interactionMode: mode })
        ctx.publish()
      } catch (error) {
        // The approval is already committed and must not be answered twice.
        ctx.logger.warn('saving the mode after a Claude plan decision failed', {
          scope: 'plan-items',
          sessionId: ctx.sessionId,
          error
        })
      }
    }
  }
  return {
    ok: true,
    value: { itemId: appended.itemId, revision: appended.revision, resolution }
  }
}

/** A question Quirky asked, not the agent: answered in the journal and routed to its asker, so no
 *  adapter or live agent is involved. */
async function answerHostOwnedPrompt(
  ctx: AgentSessionTurnContext,
  input: AgentSessionPromptRequest,
  prompt: AgentJournalApprovalItem | AgentJournalQuestionItem
): Promise<TurnOutcome<AgentSessionPromptResult>> {
  const choice = readPromptChoice(prompt, input)
  const identity = parseAgentJournalItemKey(input.itemId)
  if (!choice || !identity) {
    return invalid('optionRejected', `The answer does not match item ${input.itemId}.`)
  }
  const resolution: AgentJournalResolution = {
    state: 'resolved',
    selectedOptionId: choice.selectedOptionId,
    ...(choice.response.kind === 'answers' ? { answers: choice.response.answers } : {}),
    resolvedBy: ctx.resolvedBy,
    resolvedAt: ctx.now()
  }
  const raised = ctx.journal.snapshot().items.find((item) => item.itemId === input.itemId)
  const appended = await ctx.journal.appendItem(
    identity,
    { ...prompt, resolution },
    { fence: ctx.fence, turnScope: raised?.turnScope ?? AGENT_JOURNAL_THREAD_SCOPE },
    ctx.operationReceipt
  )
  answerHostQuestion(ctx.sessionId, input.itemId, choice.selectedOptionId)
  return { ok: true, value: { itemId: appended.itemId, revision: appended.revision, resolution } }
}

/** The answer a resolved prompt row carries, the one its writer was accepted with. */
export function promptRowAnswer(row: JournalRow | undefined): AgentSessionPromptResult {
  const body = row?.kind === 'item' ? row.body : undefined
  if (row?.kind !== 'item' || (body?.kind !== 'approval' && body?.kind !== 'question')) {
    throw new Error('an accepted prompt answer requires its prompt row')
  }
  return { itemId: row.itemId, revision: row.revision, resolution: body.resolution }
}

/** What a receipt keeps of an accepted answer: everything its replay says, so the journal's
 *  later revisions or a rewind never change it. */
export function promptAnswerReceipt(answer: AgentSessionPromptResult): CommandReceiptResult {
  const { state, selectedOptionId, answers, resolvedBy, resolvedAt } = answer.resolution
  if (state !== 'resolved') {
    throw new Error('an accepted prompt answer is resolved')
  }
  return {
    kind: 'prompt-answer',
    itemId: answer.itemId,
    revision: answer.revision,
    resolution: {
      state,
      selectedOptionId,
      ...(answers
        ? {
            answers: answers.map(({ questionId, optionIds, other }) => ({
              questionId,
              optionIds,
              ...(other === undefined ? {} : { other })
            }))
          }
        : {}),
      resolvedBy,
      resolvedAt
    }
  }
}

export function acceptedPromptAnswer(
  receipt: CommandReceiptResult | undefined
): AgentSessionPromptResult | null {
  return receipt?.kind === 'prompt-answer'
    ? { itemId: receipt.itemId, revision: receipt.revision, resolution: receipt.resolution }
    : null
}
