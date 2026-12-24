import { afterEach, describe, expect, it, vi } from 'vitest'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../shared/agent-session-journal-types'
import { agentJournalSubmissionKey } from '../../shared/agent-session-journal-item-key'
import { STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY } from '../../shared/protocol-version'
import {
  attach,
  CALLER,
  envelope,
  hostTestState
} from '../native-chat/agent-session-wire/structured-agent-session-host-test-harness'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as THREAD,
  hostTestMessage
} from '../native-chat/agent-session-wire/structured-agent-session-host-test-data'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/structured-agent-session-registry'
import { ChatPromptSource } from '../needs-you/sources/chat-prompt'
import { sourceTestLedger } from '../needs-you/sources/source-test-ledger.test-fixture'
import { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import { answerNeedsYouChatPrompt } from '../runtime/rpc/methods/needs-you-chat-prompt'
import {
  endAvatarChatReportWait,
  pendingAvatarChatReport,
  waitForAvatarChatReport
} from './avatar-chat-follow-up'
import { offerToAvatar } from './avatar-offer'
import { offerAvatarTurnCompletion } from './avatar-started-work'

vi.mock('./avatar-offer', () => ({ offerToAvatar: vi.fn() }))

afterEach(() => {
  const wait = pendingAvatarChatReport(SESSION)
  if (wait !== null) {
    endAvatarChatReportWait(wait)
  }
  setStructuredAgentSessionHost(null)
  vi.clearAllMocks()
})

describe('avatar follow-up after a Needs you chat answer', () => {
  it.each(['desktop', 'mobile'] as const)(
    'keeps the awaited chat report when the question is answered on %s',
    async (surface) => {
      const { host, acquire, answerPrompt } = hostTestState()
      const { ledger, dispose } = sourceTestLedger(() => NOW)
      const source = new ChatPromptSource({
        ledger: () => ledger,
        readAgent: () => 'codex',
        now: () => NOW
      })
      const reports: Promise<void>[] = []
      const stop = host.subscribeTurnCompletions({
        id: 'avatar-question-follow-up',
        onPrompts: (snapshot) => source.reconcile(snapshot),
        emit: (event) => {
          reports.push(
            offerAvatarTurnCompletion(event, async (sessionId) => {
              const history = await host.history({ sessionId, direction: 'tail' })
              if (!history.ok) {
                throw new Error('the chat journal must remain readable')
              }
              return history.page
            })
          )
        }
      })
      try {
        await attach()
        setStructuredAgentSessionHost(host)
        const body = hostTestMessage('Build the option I choose, then report back.')
        const sent = await host.send(CALLER, {
          envelope: envelope('agentSession.send', { body }),
          body
        })
        if (!sent.ok) {
          throw new Error('the avatar prompt must be accepted')
        }
        await host.waitForSendSettlement(SESSION, sent.value.clientMessageId, { budgetMs: 1_000 })
        const wait = waitForAvatarChatReport(SESSION, sent.value.clientMessageId, NOW)
        const events = acquire.mock.calls.at(-1)?.[0].events
        if (!events) {
          throw new Error('the chat provider must be acquired')
        }
        const turn = {
          provider: 'codex',
          threadId: THREAD,
          turnId: 'turn-1',
          ordinal: 900
        } as const
        events.appendItem(
          turn,
          {
            kind: 'turn',
            turnId: 'turn-1',
            state: 'running',
            userItemId: agentJournalSubmissionKey(sent.value.clientMessageId)
          },
          { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
        )
        events.appendItem(
          { provider: 'codex', threadId: THREAD, turnId: 'turn-1', ordinal: 901 },
          {
            kind: 'question',
            question: 'Which option should I build?',
            options: [{ id: 'search', label: 'Forgiving search' }],
            resolution: {
              state: 'pending',
              selectedOptionId: null,
              resolvedBy: null,
              resolvedAt: null
            }
          },
          { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
        )
        await host.flushStreamedEvents(SESSION)
        const question = ledger.snapshot().find((item) => item.kind === 'chat-prompt')
        if (!question) {
          throw new Error('Needs you must present the chat question')
        }
        await answerNeedsYouChatPrompt(
          {
            runtime: new QuirkyRuntimeService(),
            clientId: CALLER.callerKey,
            ...(surface === 'mobile'
              ? {
                  clientKind: 'mobile' as const,
                  clientCapabilities: [STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY]
                }
              : {})
          },
          question,
          { optionId: 'search' }
        )
        expect(answerPrompt).toHaveBeenCalledOnce()
        expect(pendingAvatarChatReport(SESSION)).toBe(wait)
        expect(ledger.snapshot().filter((item) => item.kind === 'chat-prompt')).toEqual([])
        expect(offerToAvatar).not.toHaveBeenCalled()

        events.appendItem(
          turn,
          {
            kind: 'turn',
            turnId: 'turn-1',
            state: 'completed',
            outcome: 'success',
            userItemId: agentJournalSubmissionKey(sent.value.clientMessageId),
            completedAt: NOW
          },
          { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
        )
        await host.flushStreamedEvents(SESSION)
        await Promise.all(reports)
        expect(pendingAvatarChatReport(SESSION)).toBeNull()
        expect(offerToAvatar).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({
            kind: 'finished',
            source: { kind: 'agent-session', id: SESSION, worktreeId: 'workspace-1' },
            directNotice: null
          })
        )
      } finally {
        stop()
        dispose()
      }
    }
  )
})
