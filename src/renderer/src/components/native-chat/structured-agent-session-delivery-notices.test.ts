import { describe, expect, it } from 'vitest'
import type { AgentSessionFailureFact } from '../../../../shared/agent-session-failure'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../../../shared/agent-session-journal-types'
import { agentSessionFailureWords } from '../../../../shared/agent-session-failure-words'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '../../../../shared/agent-session-journal-item-key'
import { structuredAgentSessionStartFailureRowIdentity } from '../../../../shared/structured-agent-session-start-failure-row-key'
import {
  structuredAgentSessionDeliveryNotices,
  structuredAgentSessionStartFailureFacts
} from './structured-agent-session-delivery-notices'
import type { StructuredAgentSessionPendingSend } from './structured-agent-session-pending-sends'

const SENDING = 'Sending…'
const WAITING = 'Waiting for acknowledgement'

function body(text: string): StructuredAgentSessionPendingSend['body'] {
  return { kind: 'message', role: 'user', blocks: [{ type: 'text', text }] }
}

function pending(
  clientMessageId: string,
  phase: StructuredAgentSessionPendingSend['phase']
): StructuredAgentSessionPendingSend {
  return {
    clientMessageId,
    sessionId: 'session-1',
    body: body(clientMessageId),
    previewUris: [],
    queuedAt: 1,
    phase,
    issued: true
  }
}

function row(
  clientMessageId: string,
  dispatchState: AgentJournalSubmission['dispatchState'],
  patch: Partial<AgentJournalSubmission> = {}
): AgentJournalSubmission {
  return {
    clientMessageId,
    fence: 1,
    payloadFingerprint: clientMessageId,
    dispatchState,
    providerItemId: null,
    reason: null,
    submittedAt: 1,
    resolvedAt: dispatchState === 'pending' ? null : 1,
    ...patch
  }
}

function notices(args: {
  pending?: StructuredAgentSessionPendingSend[]
  submissions?: AgentJournalSubmission[]
  journalItems?: AgentJournalRenderItem[]
  delayedLegacyMessageIds?: ReadonlySet<string>
  startFailures?: AgentSessionFailureFact[]
}) {
  return structuredAgentSessionDeliveryNotices({
    pending: args.pending ?? [],
    submissions: args.submissions ?? [],
    journalItems: args.journalItems ?? [],
    delayedLegacyMessageIds: args.delayedLegacyMessageIds,
    agentName: 'Claude',
    startFailures: args.startFailures ?? []
  })
}

function texts(map: ReturnType<typeof notices>): Record<string, string> {
  return Object.fromEntries(
    [...map].map(([id, notice]) => [
      id,
      notice.sending ? SENDING : notice.waiting ? WAITING : notice.text
    ])
  )
}

describe('the line under each of the chat own messages', () => {
  it('says only that a message on its way is sending', () => {
    expect(texts(notices({ pending: [pending('a', 'sending')] }))).toEqual({
      [agentJournalSubmissionKey('a')]: SENDING
    })
    // The host's row draws a recorded one.
    expect(texts(notices({ pending: [pending('c', 'recorded')] }))).toEqual({})
  })

  const running: AgentJournalRenderItem = {
    itemId: 'turn-1',
    revision: 1,
    sequence: 1,
    observedAt: 1,
    body: {
      kind: 'turn',
      turnId: 'turn-1',
      state: 'running',
      userItemId: 'quirky:first',
      startedAt: 1
    }
  }

  it('keeps a handed-over steer waiting until the provider acknowledges it', () => {
    const submitted = row('steer', 'pending', { handoverRecorded: true, handedOverAt: 2 })
    const journalItems = [running]
    expect(texts(notices({ submissions: [submitted], journalItems }))).toEqual({
      [agentJournalSubmissionKey('steer')]: WAITING
    })
    expect(
      texts(
        notices({ pending: [pending('steer', 'sending')], submissions: [submitted], journalItems })
      )
    ).toEqual({ [agentJournalSubmissionKey('steer')]: WAITING })
    expect(
      texts(notices({ submissions: [{ ...submitted, dispatchState: 'accepted' }], journalItems }))
    ).toEqual({})
  })

  it('does not warn about a command when the pending handover opens its own turn', () => {
    const submitted = row('first', 'pending', { handoverRecorded: true, handedOverAt: 2 })
    expect(texts(notices({ submissions: [submitted], journalItems: [running] }))).toEqual({})
    expect(
      texts(
        notices({
          submissions: [submitted],
          journalItems: [running],
          delayedLegacyMessageIds: new Set(['first'])
        })
      )
    ).toEqual({})
    expect(
      texts(
        notices({
          submissions: [{ ...submitted, clientMessageId: 'steer' }],
          journalItems: [running]
        })
      )
    ).toEqual({ [agentJournalSubmissionKey('steer')]: WAITING })
  })

  it.each([2, 3])(
    'ignores a turn finished at %s and subagent work for a send at 3',
    (completedAt) => {
      const submitted = row('next', 'pending', { handoverRecorded: true, handedOverAt: 3 })
      expect(
        texts(
          notices({
            submissions: [submitted],
            journalItems: [
              {
                ...running,
                body: {
                  kind: 'turn',
                  turnId: 'turn-1',
                  state: 'completed',
                  startedAt: 1,
                  completedAt
                }
              },
              { ...running, itemId: 'child', agentId: 'child' }
            ]
          })
        )
      ).toEqual({})
    }
  )

  it('uses journal order for an older handover without its own timestamp', () => {
    expect(
      texts(
        notices({
          submissions: [row('legacy', 'pending', { submittedSequence: 2 })],
          journalItems: [running]
        })
      )
    ).toEqual({ [agentJournalSubmissionKey('legacy')]: WAITING })
  })

  it('breaks equal host-clock timestamps with journal order', () => {
    const submission = row('steer', 'pending', {
      handoverRecorded: true,
      handedOverAt: 1,
      submittedSequence: 2
    })
    expect(texts(notices({ submissions: [submission], journalItems: [running] }))).toEqual({
      [agentJournalSubmissionKey('steer')]: WAITING
    })
    expect(
      texts(
        notices({
          submissions: [{ ...submission, clientMessageId: 'first' }],
          journalItems: [running]
        })
      )
    ).toEqual({})
  })

  it('leaves a host-queued message to its card, but covers a send to an older host', () => {
    expect(
      texts(notices({ submissions: [row('queued', 'pending', { handoverRecorded: true })] }))
    ).toEqual({})
    expect(texts(notices({ submissions: [row('legacy', 'pending')] }))).toEqual({})
    expect(
      texts(
        notices({
          submissions: [row('legacy', 'pending')],
          delayedLegacyMessageIds: new Set(['legacy'])
        })
      )
    ).toEqual({ [agentJournalSubmissionKey('legacy')]: WAITING })
  })

  it("says nothing on a message the host recorded but couldn't confirm, as the common pattern", () => {
    expect(
      texts(
        notices({
          submissions: [row('a', 'unknown', { recovered: true }), row('b', 'accepted')]
        })
      )
    ).toEqual({})
  })

  it("words a message the host rejected from the host's fact, with no control", () => {
    const map = notices({
      submissions: [row('a', 'rejected', { reason: 'Claude does not support the image type .bmp' })]
    })
    const notice = map.get(agentJournalSubmissionKey('a'))
    expect(notice?.text).toBe('Claude does not support the image type .bmp')
    expect(notice?.onDismiss).toBeUndefined()
  })

  it('says nothing for a message a Stop withdrew: it went back to the composer', () => {
    expect(
      texts(notices({ submissions: [row('a', 'rejected', { rejection: { kind: 'cancelled' } })] }))
    ).toEqual({})
  })

  describe('a message rejected by a start whose row already says why', () => {
    const startFailed: AgentSessionFailureFact = {
      kind: 'startFailed',
      refusal: { code: 'agent_session_identity_required', details: { reason: 'recordMissing' } }
    }
    const statusRow = (itemId: string, fact: AgentSessionFailureFact): AgentJournalRenderItem => ({
      itemId,
      revision: 1,
      sequence: 1,
      observedAt: 1,
      body: {
        kind: 'status',
        tone: 'error',
        ...agentSessionFailureWords(fact, { agentName: 'Claude', surface: 'row' })
      }
    })
    const startRowKey = agentJournalItemKey(structuredAgentSessionStartFailureRowIdentity('gen'))

    it('reads only the start-failure rows', () => {
      expect(
        structuredAgentSessionStartFailureFacts([
          statusRow(startRowKey, startFailed),
          statusRow(agentJournalSubmissionKey('exit-row'), { kind: 'providerExited' })
        ])
      ).toEqual([startFailed])
    })

    it('says only that it was not sent, and words a rejection no row states in full', () => {
      const facts = structuredAgentSessionStartFailureFacts([statusRow(startRowKey, startFailed)])
      const recorded = (id: string) =>
        row(id, 'rejected', { reason: 'Written by the host.', rejection: startFailed })
      expect(texts(notices({ submissions: [recorded('first')], startFailures: facts }))).toEqual({
        [agentJournalSubmissionKey('first')]: 'Your message was not sent.'
      })
      expect(texts(notices({ submissions: [recorded('first')] }))).toEqual({
        [agentJournalSubmissionKey('first')]: "Claude couldn't start. Start a new chat to continue."
      })
    })
  })
})
