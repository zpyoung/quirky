import { useEffect, useMemo, useRef } from 'react'
import type { BrainstormAnswer } from '../../../../../shared/agent-session-brainstorm/brainstorm-events'
import type {
  AgentSessionBrainstormChangeResult,
  AgentSessionBrainstormCommentResult,
  AgentSessionBrainstormConfirmEditResult,
  AgentSessionBrainstormContinueResult,
  AgentSessionBrainstormDraftResult,
  AgentSessionBrainstormReadDraftResult,
  AgentSessionBrainstormReadMockResult,
  AgentSessionBrainstormReadSpecResult,
  AgentSessionBrainstormRemindResult,
  AgentSessionBrainstormResumeResult,
  AgentSessionBrainstormStartResult,
  AgentSessionBrainstormSubmitResult
} from '../../../../../shared/rpc-contract/agent-session-brainstorm-params'
import type { AgentJournalRenderItem } from '../../../../../shared/agent-session-journal-types'
import type { RuntimeClientTarget } from '../../../../../shared/runtime-client-target'
import { callStructuredAgentSession } from '@/runtime/structured-agent-session-client'
import { useStructuredAgentSessionMutate } from '@/components/native-chat/use-structured-agent-session-mutate'
import { selectBrainstorm, type BrainstormView } from './brainstorm-projection'

const METHOD = 'agentSession.brainstorm'

/** What the owner can do to a brainstorm. Each write reports whether the host took it; a refusal
 *  has already been shown as a toast, except a draft, which saves quietly. */
export type BrainstormActions = {
  start(idea: string): Promise<boolean>
  submit(stepId: string, answer: BrainstormAnswer): Promise<boolean>
  saveDraft(stepId: string, draft: unknown): Promise<boolean>
  readDraft(stepId: string): Promise<unknown>
  comment(blockId: string, text: string, threadId?: string): Promise<boolean>
  change(decisionId: string): Promise<boolean>
  confirmEdit(stepId: string, decision: 'confirm' | 'cancel'): Promise<boolean>
  continueResearch(): Promise<boolean>
  remind(): Promise<boolean>
  /** The chat that now holds the brainstorm: another one when `agent` is given. */
  resume(agent?: string): Promise<string | null>
  readMock(version: number): Promise<AgentSessionBrainstormReadMockResult | null>
  readSpec(): Promise<AgentSessionBrainstormReadSpecResult | null>
}

export type BrainstormController = BrainstormView & {
  sessionId: string
  target: RuntimeClientTarget
  /** The chat's agent, and its name as the owner sees it. */
  agent: string
  agentLabel: string
  actions: BrainstormActions
}

/** The brainstorm in a chat's journal with the host calls that answer it. */
export function useBrainstorm(args: {
  sessionId: string
  target: RuntimeClientTarget
  agent: string
  journalItems: readonly AgentJournalRenderItem[]
  fence: number | null
  agentLabel: string
  /** Called with the new chat's id when Resume with another agent moved the brainstorm there. */
  onResumedInNewChat?: (sessionId: string, agent: string) => void
}): BrainstormController {
  const {
    sessionId,
    target,
    agent: chatAgent,
    journalItems,
    fence,
    agentLabel,
    onResumedInNewChat
  } = args
  const stateRef = useRef({ fence })
  useEffect(() => {
    stateRef.current = { fence }
  }, [fence])
  const { write, mutate } = useStructuredAgentSessionMutate({
    sessionId,
    target,
    stateRef,
    agentName: agentLabel
  })
  const view = useMemo(() => selectBrainstorm(journalItems), [journalItems])
  const onResumedRef = useRef(onResumedInNewChat)
  useEffect(() => {
    onResumedRef.current = onResumedInNewChat
  }, [onResumedInNewChat])

  const actions = useMemo<BrainstormActions>(() => {
    const method = (name: string): string => `${METHOD}.${name}`
    const done = async <T>(name: string, fields: Record<string, unknown>): Promise<T | null> =>
      mutate<T>(method(name), method(name), fields)
    const read = async <T>(name: string, params: Record<string, unknown>): Promise<T | null> => {
      try {
        return await callStructuredAgentSession<T>(target, method(name), { sessionId, ...params })
      } catch {
        return null
      }
    }
    return {
      start: async (idea) =>
        (await done<AgentSessionBrainstormStartResult>('start', { idea })) !== null,
      submit: async (stepId, answer) =>
        (await done<AgentSessionBrainstormSubmitResult>('submit', { stepId, answer })) !== null,
      saveDraft: async (stepId, draft) =>
        (
          await write<AgentSessionBrainstormDraftResult>(method('draft'), method('draft'), {
            stepId,
            draft
          })
        ).kind === 'done',
      readDraft: async (stepId) =>
        (await read<AgentSessionBrainstormReadDraftResult>('readDraft', { stepId }))?.draft ?? null,
      comment: async (blockId, text, threadId) =>
        (await done<AgentSessionBrainstormCommentResult>('comment', {
          blockId,
          text,
          ...(threadId === undefined ? {} : { threadId })
        })) !== null,
      change: async (decisionId) =>
        (await done<AgentSessionBrainstormChangeResult>('change', { decisionId })) !== null,
      confirmEdit: async (stepId, decision) =>
        (await done<AgentSessionBrainstormConfirmEditResult>('confirmEdit', {
          stepId,
          decision
        })) !== null,
      continueResearch: async () =>
        (await done<AgentSessionBrainstormContinueResult>('continue', {})) !== null,
      remind: async () => (await done<AgentSessionBrainstormRemindResult>('remind', {})) !== null,
      resume: async (agent) => {
        const result = await done<AgentSessionBrainstormResumeResult>(
          'resume',
          agent === undefined ? {} : { agent }
        )
        if (result && agent !== undefined && result.sessionId !== sessionId) {
          onResumedRef.current?.(result.sessionId, agent)
        }
        return result?.sessionId ?? null
      },
      readMock: (version) => read<AgentSessionBrainstormReadMockResult>('readMock', { version }),
      readSpec: () => read<AgentSessionBrainstormReadSpecResult>('readSpec', {})
    }
  }, [mutate, sessionId, target, write])

  return useMemo(
    () => ({ ...view, sessionId, target, agent: chatAgent, agentLabel, actions }),
    [actions, agentLabel, chatAgent, sessionId, target, view]
  )
}
