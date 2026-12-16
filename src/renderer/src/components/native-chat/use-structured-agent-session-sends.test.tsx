// @vitest-environment happy-dom

import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type * as ReadOwnerModule from './structured-agent-session-read-owner'
import type { AgentJournalSubmission } from '../../../../shared/agent-session-journal-types'

const mocks = vi.hoisted(() => {
  const hostSkillsState: { current: 'unknown' | 'supported' | 'unsupported' } = {
    current: 'unknown'
  }
  const readOwner = { current: false, listeners: new Set<() => void>() }
  return { call: vi.fn(), hostSkillsState, readOwner }
})

vi.mock('@/runtime/structured-agent-session-client', () => ({
  callStructuredAgentSession: mocks.call
}))
vi.mock('@/runtime/structured-agent-session-host-capability', () => ({
  useStructuredAgentSessionHostCapabilityState: () => mocks.hostSkillsState.current
}))

vi.mock('./structured-agent-session-read-owner', async (importOriginal) => ({
  ...(await importOriginal<typeof ReadOwnerModule>()),
  getStructuredAgentSessionReadOwner: () => fakeReadOwner
}))

import { resetStructuredAgentSessionSendsForTests } from './structured-agent-session-message-sender'
import { getStructuredAgentSessionSendNotice } from './structured-agent-session-pending-sends'
import {
  recordUnconfirmedSend,
  resetUnconfirmedSendsForTests,
  unconfirmedSendFor
} from './structured-agent-session-unconfirmed-sends'
import { useStructuredAgentSessionSends } from './use-structured-agent-session-sends'

const QUEUEING = { capability: 'supported', enabled: true } as const

const fakeReadOwner = {
  subscribe: (listener: () => void) => {
    mocks.readOwner.listeners.add(listener)
    return () => {
      mocks.readOwner.listeners.delete(listener)
    }
  },
  getSnapshot: () => ({ current: mocks.readOwner.current })
}

afterEach(() => {
  resetStructuredAgentSessionSendsForTests()
  resetUnconfirmedSendsForTests()
  mocks.hostSkillsState.current = 'unknown'
  mocks.readOwner.current = false
})

// The composer moves the reader only for a message the transcript draws as a bubble.
it.each([
  ['a text follow-up while the agent works', QUEUEING, true, [], 'queued'],
  ['the same follow-up when the agent is idle', QUEUEING, false, [], true],
  ['with the queue setting off', { capability: 'supported', enabled: false }, true, [], true],
  [
    'an image follow-up, which queues like text',
    QUEUEING,
    true,
    [{ path: '/a.png', previewUri: '/a.png' }],
    'queued'
  ]
] as const)(
  'answers whether %s waits as a queued card',
  (_case, queue, isWorking, images, admission) => {
    mocks.call.mockImplementation(() => new Promise(() => {}))
    const { result } = renderHook(() =>
      useStructuredAgentSessionSends({
        sessionId: 'session-1',
        target: { kind: 'local' },
        fence: 1,
        submissions: [],
        queuedMessageIds: [],
        queue,
        historyLoaded: false,
        isWorking
      })
    )
    let sent: boolean | 'queued' = false
    act(() => {
      sent = result.current.send('follow up', images)
    })
    expect(sent).toBe(admission)
  }
)

it('takes no second send while the first is out', () => {
  mocks.call.mockImplementation(() => new Promise(() => {}))
  const { result } = renderHook(() =>
    useStructuredAgentSessionSends({
      sessionId: 'session-1',
      target: { kind: 'local' },
      fence: 1,
      submissions: [],
      queuedMessageIds: [],
      queue: QUEUEING,
      historyLoaded: false,
      isWorking: true
    })
  )
  let first: boolean | 'queued' = false
  let second: boolean | 'queued' = true
  act(() => {
    first = result.current.send('one')
    second = result.current.send('two')
  })
  expect(first).toBe('queued')
  expect(second).toBe(false)
})

describe('picked skills', () => {
  const skills = [{ name: 'pdf', path: '/skills/pdf/SKILL.md' }]

  function sendPick(hostSkills: 'unknown' | 'supported' | 'unsupported') {
    mocks.hostSkillsState.current = hostSkills
    mocks.call.mockImplementation(() => new Promise(() => {}))
    const { result } = renderHook(() =>
      useStructuredAgentSessionSends({
        sessionId: 'session-1',
        target: { kind: 'local' },
        fence: 1,
        submissions: [],
        queuedMessageIds: [],
        queue: QUEUEING,
        historyLoaded: false
      })
    )
    act(() => {
      result.current.send('/pdf merge these', [], { skills })
    })
    return result.current.pending[0]?.body
  }

  it('records the pick on the message when the host takes skill refs', () => {
    expect(sendPick('supported')).toMatchObject({ skills })
  })

  it.each(['unknown', 'unsupported'] as const)(
    'sends the text alone while the host is %s on skill refs',
    (state) => {
      expect(sendPick(state)).not.toHaveProperty('skills')
    }
  )
})

describe('a send the host never answered', () => {
  const ABSENT = 'The agent didn’t receive your last message. Send it again when you’re ready.'
  const ACCEPTED = 'Your last message reached the agent.'

  function lostSend() {
    recordUnconfirmedSend({
      sessionId: 'session-1',
      clientMessageId: 'msg-1',
      text: 'hello',
      at: new Date().toISOString()
    })
  }

  function acceptedRow(): AgentJournalSubmission {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the fields the sender reads.
    return {
      clientMessageId: 'msg-1',
      dispatchState: 'accepted',
      submittedAt: 1
    } as AgentJournalSubmission
  }

  function openChat(historyLoaded: boolean, submissions: readonly AgentJournalSubmission[] = []) {
    return renderHook(() =>
      useStructuredAgentSessionSends({
        sessionId: 'session-1',
        target: { kind: 'local' },
        fence: 1,
        submissions,
        queuedMessageIds: [],
        queue: QUEUEING,
        historyLoaded
      })
    )
  }

  it('settles absent from a complete, current read of the latest page without its id', () => {
    lostSend()
    mocks.readOwner.current = true
    openChat(true)
    expect(unconfirmedSendFor('session-1')).toBeNull()
    expect(getStructuredAgentSessionSendNotice('session-1')).toBe(ABSENT)
  })

  it('does not settle absent from a read the host has not confirmed as current', () => {
    lostSend()
    openChat(true)
    expect(unconfirmedSendFor('session-1')).not.toBeNull()
  })

  it('does not settle absent from a read whose latest page has not loaded', () => {
    lostSend()
    mocks.readOwner.current = true
    openChat(false)
    expect(unconfirmedSendFor('session-1')).not.toBeNull()
  })

  it('settles absent once a stale read catches up with the host', () => {
    lostSend()
    openChat(true)
    expect(unconfirmedSendFor('session-1')).not.toBeNull()
    act(() => {
      mocks.readOwner.current = true
      for (const listener of mocks.readOwner.listeners) {
        listener()
      }
    })
    expect(unconfirmedSendFor('session-1')).toBeNull()
    expect(getStructuredAgentSessionSendNotice('session-1')).toBe(ABSENT)
  })

  it('settles accepted from a current read that holds its id, and not from a stale one', () => {
    lostSend()
    const { unmount } = openChat(true, [acceptedRow()])
    expect(unconfirmedSendFor('session-1')).not.toBeNull()
    unmount()
    mocks.readOwner.current = true
    openChat(true, [acceptedRow()])
    expect(unconfirmedSendFor('session-1')).toBeNull()
    expect(getStructuredAgentSessionSendNotice('session-1')).toBe(ACCEPTED)
  })
})
