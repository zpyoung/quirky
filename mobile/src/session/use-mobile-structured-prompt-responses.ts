import { useCallback, useState } from 'react'
import type { AgentSessionPromptResult } from '../../../src/shared/agent-session-wire'
import type { AgentJournalQuestionItem } from '../../../src/shared/agent-session-journal-types'
import type { RpcClient } from '../transport/rpc-client'
import { answerNeedsYouItem, type NeedsYouAnswer } from '../needs-you/needs-you-operations'
import {
  AGENT_SESSION_RESPONSE_OPTION_ID_MAX_LENGTH,
  legacyAgentSessionSelectedOptionId,
  type AgentSessionQuestionAnswer
} from '../../../src/shared/agent-session-question-answer'
import type { StructuredAgentSessionState } from '../../../src/shared/structured-agent-session-reducer'
import {
  actionableStructuredApproval,
  actionableStructuredQuestion
} from './mobile-structured-actionable-prompt'
import {
  structuredApprovalResponseTarget,
  structuredQuestionResponseTarget
} from './mobile-structured-agent-prompts'
import type {
  StructuredAgentSessionMutate,
  StructuredAgentSessionMutationResult
} from './mobile-structured-agent-session-rpc'
import {
  advanceGroupedQuestion,
  groupedQuestionPromptKey,
  type GroupedQuestionDraft
} from './mobile-structured-grouped-question'

/**
 * Answering the two durable prompt kinds. Kept beside the session hook rather than inside it
 * because grouped questions carry their own multi-step draft, which is state the rest of the
 * session does not touch.
 */
export function useMobileStructuredPromptResponses(args: {
  stateRef: { readonly current: StructuredAgentSessionState }
  sessionKey: string
  mutate: StructuredAgentSessionMutate
  needsYou?: { client: RpcClient; sessionId: string; epoch: string | null }
  /** Host takes structured `answers`; otherwise the answer is packed into `optionId`. */
  questionAnswersSupported: boolean | null
  onSendError: (message: string) => void
  /** The prompt the person chose to answer, which the session shows; null answers the first. */
  focusedPromptId?: string | null
}): {
  groupedDraft: GroupedQuestionDraft | null
  respondPermission: (optionId: string) => Promise<boolean>
  respondQuestion: (answer: string) => Promise<boolean>
} {
  const { needsYou, mutate, onSendError, questionAnswersSupported, sessionKey, stateRef } = args
  const focusedPromptId = args.focusedPromptId ?? null
  const { client, sessionId, epoch } = needsYou ?? {}
  const answerInNeedsYou = useCallback(
    async (target: { itemId: string; expectedRevision: number }, answer: NeedsYouAnswer) => {
      if (!client || !sessionId || !epoch) {
        return 'rejected' as const
      }
      const result = await answerNeedsYouItem(
        client,
        {
          sessionId,
          promptId: target.itemId,
          epoch,
          revision: target.expectedRevision
        },
        answer
      )
      if (result.kind === 'done') {
        return 'accepted' as const
      }
      onSendError(
        result.kind === 'failed' ? result.message : 'That request is no longer waiting here.'
      )
      return 'rejected' as const
    },
    [client, sessionId, epoch, onSendError]
  )
  // Partially answered grouped question, held only until its last step is submitted. The session it
  // was collected in is stored with it and checked on read, so switching sessions drops the draft
  // without an effect that would render the stale one for a frame first.
  const [collected, setCollected] = useState<{
    sessionKey: string
    draft: GroupedQuestionDraft
  } | null>(null)
  const groupedDraft = collected?.sessionKey === sessionKey ? collected.draft : null

  const respondPermission = useCallback(
    async (optionId: string): Promise<boolean> => {
      const target = structuredApprovalResponseTarget(
        optionId,
        actionableStructuredApproval(stateRef.current, focusedPromptId)
      )
      if (!target) {
        return false
      }
      if (client) {
        return (await answerInNeedsYou(target, { optionId: target.optionId })) === 'accepted'
      }
      const result = await mutate<AgentSessionPromptResult>(
        'agentSession.respondToApproval',
        'agentSession.respondTo:approval',
        target
      )
      if (result.status === 'unknown') {
        onSendError('Response unconfirmed — check chat before retrying')
        return false
      }
      return result.status === 'accepted'
    },
    [answerInNeedsYou, client, focusedPromptId, mutate, onSendError, stateRef]
  )

  const sendAnswers = useCallback(
    (
      target: { itemId: string; expectedRevision: number },
      body: Pick<AgentJournalQuestionItem, 'questions'>,
      answers: AgentSessionQuestionAnswer[]
    ): Promise<Pick<
      StructuredAgentSessionMutationResult<AgentSessionPromptResult>,
      'status'
    > | null> => {
      if (client) {
        return answerInNeedsYou(target, { answers }).then((status) => ({ status }))
      }
      const send = (fields: Record<string, unknown>) =>
        mutate<AgentSessionPromptResult>(
          'agentSession.respondToQuestion',
          'agentSession.respondTo:question',
          { ...target, ...fields }
        )
      if (questionAnswersSupported === true) {
        return send({ answers })
      }
      const optionId = legacyAgentSessionSelectedOptionId(body, answers)
      if (optionId === null) {
        return Promise.resolve(null)
      }
      if (optionId.length > AGENT_SESSION_RESPONSE_OPTION_ID_MAX_LENGTH) {
        // Too long to pack for any host: while support is unknown, `answers` is the only form that can land.
        if (questionAnswersSupported === null) {
          return send({ answers })
        }
        onSendError('Update Quirky on your computer to send answers this long')
        return Promise.resolve(null)
      }
      return send({ optionId })
    },
    [answerInNeedsYou, client, mutate, onSendError, questionAnswersSupported]
  )

  const respondQuestion = useCallback(
    async (answer: string): Promise<boolean> => {
      const prompt = actionableStructuredQuestion(stateRef.current, focusedPromptId)
      if (prompt?.body.questions) {
        const promptKey = groupedQuestionPromptKey(prompt.itemId, prompt.revision)
        const grouped = advanceGroupedQuestion({
          response: answer,
          questions: prompt.body.questions,
          draft: groupedDraft,
          promptKey
        })
        if (!grouped) {
          return false
        }
        if (grouped.kind === 'advance') {
          setCollected({ sessionKey, draft: grouped.draft })
          return true
        }
        const result = await sendAnswers(
          { itemId: prompt.itemId, expectedRevision: prompt.revision },
          prompt.body,
          grouped.answers
        )
        if (!result) {
          return false
        }
        if (result.status !== 'rejected') {
          // The group left the phone; a retry must start from the first question, not a stale tail.
          setCollected((current) =>
            current?.sessionKey === sessionKey && current.draft.promptKey === promptKey
              ? null
              : current
          )
        }
        if (result.status === 'unknown') {
          onSendError('Answer unconfirmed — check chat before retrying')
          return false
        }
        return result.status === 'accepted'
      }
      const target = structuredQuestionResponseTarget(answer, prompt)
      if (!target) {
        return false
      }
      const result = await sendAnswers(
        { itemId: target.itemId, expectedRevision: target.expectedRevision },
        // Grouped questions returned above, so this is a single question.
        {},
        [target.answer]
      )
      if (!result) {
        return false
      }
      if (result.status === 'unknown') {
        onSendError('Answer unconfirmed — check chat before retrying')
        return false
      }
      return result.status === 'accepted'
    },
    [focusedPromptId, groupedDraft, onSendError, sendAnswers, sessionKey, stateRef]
  )

  return { groupedDraft, respondPermission, respondQuestion }
}
