// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentJournalSubmission } from '../../../../shared/agent-session-journal-types'
import { formatScreenContextEnvelope } from '../../../../shared/avatar/avatar-envelopes'

const mocks = vi.hoisted(() => ({
  call: vi.fn(),
  compatible: vi.fn(async (): Promise<void> => undefined),
  supports: vi.fn(async (): Promise<boolean> => true),
  handBack: vi.fn((): boolean => true),
  draft: { text: '', images: [] as { id: string }[] },
  clearDraft: vi.fn((): boolean => true)
}))

vi.mock('@/runtime/structured-agent-session-client', () => ({
  callStructuredAgentSession: mocks.call
}))
vi.mock('@/runtime/runtime-rpc-client', () => ({
  ensureRuntimeEnvironmentCompatible: mocks.compatible,
  runtimeEnvironmentSupportsCapability: mocks.supports
}))
vi.mock('./structured-agent-session-message-hand-back', () => ({
  handBackStructuredAgentSessionMessage: mocks.handBack
}))
vi.mock('./native-chat-composer-draft-store', () => ({
  structuredAgentSessionDraftScopeKey: (sessionId: string) => `agent-session:${sessionId}`,
  readNativeChatComposerDraft: () => mocks.draft,
  clearNativeChatComposerDraftIfUnchanged: mocks.clearDraft
}))

import {
  recordUnconfirmedSend,
  resetUnconfirmedSendsForTests,
  settleUnconfirmedSend,
  subscribeUnconfirmedSends,
  unconfirmedSendFor,
  UNCONFIRMED_RESEND_WAIT_MS,
  type UnconfirmedSend
} from './structured-agent-session-unconfirmed-sends'
import {
  resetStructuredAgentSessionSendsForTests,
  sendStructuredAgentSessionMessage,
  settleStructuredAgentSessionSendsFromJournal
} from './structured-agent-session-message-sender'
import {
  getStructuredAgentSessionSendNotice,
  structuredAgentSessionSendOut
} from './structured-agent-session-pending-sends'
import { noteStructuredAgentSessionFence } from './structured-agent-session-send-attempt'

const SESSION = 'session-1'
const STORAGE_KEY = 'quirky.chat.unconfirmedSends.v1'
const DAY_MS = 24 * 60 * 60 * 1000
const environment = { kind: 'environment', environmentId: 'env-1' } as const

const CHECKING = 'Checking whether your last message reached the agent…'
const ACCEPTED = 'Your last message reached the agent.'
const ABSENT = 'The agent didn’t receive your last message. Send it again when you’re ready.'

function record(extra: Partial<UnconfirmedSend> = {}): UnconfirmedSend {
  const send = {
    sessionId: SESSION,
    clientMessageId: 'msg-1',
    text: 'hello',
    at: new Date().toISOString(),
    ...extra
  }
  recordUnconfirmedSend(send)
  return send
}

function submission(
  clientMessageId: string,
  dispatchState: AgentJournalSubmission['dispatchState'] = 'accepted'
): AgentJournalSubmission {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the fields the sender reads.
  return { clientMessageId, dispatchState, submittedAt: 1 } as AgentJournalSubmission
}

async function flush(): Promise<void> {
  for (let index = 0; index < 16; index += 1) {
    await Promise.resolve()
  }
}

const refusedSend = {
  ok: false,
  refusal: { code: 'agent_session_conflict', message: 'busy', details: { reason: 'chatStarting' } }
}

function sendCalls(): unknown[][] {
  return mocks.call.mock.calls.filter((call) => call[1] === 'agentSession.send')
}

/** Sends in SESSION to the environment host and returns once the send is lost in transit. */
async function sendAndLose(text: string): Promise<void> {
  mocks.call.mockRejectedValueOnce(new Error('connection closed'))
  const sent = sendStructuredAgentSessionMessage({ sessionId: SESSION, target: environment, text })
  expect(await sent?.outcome).toBe('unconfirmed')
  await flush()
}

describe('structured agent session unconfirmed sends', () => {
  beforeEach(() => {
    mocks.call.mockReset()
    mocks.supports.mockReset()
    mocks.supports.mockResolvedValue(true)
    mocks.clearDraft.mockClear()
    mocks.draft = { text: '', images: [] }
    noteStructuredAgentSessionFence(SESSION, 4)
  })
  afterEach(() => {
    resetStructuredAgentSessionSendsForTests()
    resetUnconfirmedSendsForTests()
    vi.useRealTimers()
  })

  describe('record', () => {
    it('survives a reload of the app', async () => {
      const send = record()
      vi.resetModules()
      const reloaded = await import('./structured-agent-session-unconfirmed-sends')
      expect(reloaded.unconfirmedSendFor(SESSION)).toEqual(send)
    })

    it('keeps one record per chat and none for another', () => {
      record({ clientMessageId: 'msg-1' })
      const latest = record({ clientMessageId: 'msg-2' })
      expect(unconfirmedSendFor(SESSION)).toEqual(latest)
      expect(unconfirmedSendFor('session-2')).toBeNull()
    })

    it('drops a record older than seven days when it is read', () => {
      vi.useFakeTimers()
      vi.setSystemTime(new Date('2026-12-01T00:00:00Z'))
      record()
      vi.setSystemTime(Date.now() + 7 * DAY_MS - 1)
      expect(unconfirmedSendFor(SESSION)).not.toBeNull()
      vi.setSystemTime(Date.now() + 2)
      expect(unconfirmedSendFor(SESSION)).toBeNull()
      expect(localStorage.getItem(STORAGE_KEY)).toBeNull()
    })

    it('keeps the newest record in memory when storage refuses a write', () => {
      record({ clientMessageId: 'msg-1' })
      const refuse = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
        throw new Error('quota exceeded')
      })
      try {
        const latest = record({ clientMessageId: 'msg-2' })
        expect(unconfirmedSendFor(SESSION)).toEqual(latest)
        settleUnconfirmedSend(SESSION, 'absent')
        expect(unconfirmedSendFor(SESSION)).toBeNull()
      } finally {
        refuse.mockRestore()
      }
    })

    it('ignores stored data it cannot read', () => {
      localStorage.setItem(STORAGE_KEY, '{not json')
      expect(unconfirmedSendFor(SESSION)).toBeNull()
      localStorage.setItem(STORAGE_KEY, JSON.stringify([{ sessionId: SESSION }]))
      expect(unconfirmedSendFor(SESSION)).toBeNull()
    })
  })

  describe('settle', () => {
    it('accepted clears a draft that still equals the handed-back text, and says so once', () => {
      record()
      mocks.draft = { text: 'hello', images: [] }
      const listener = vi.fn()
      subscribeUnconfirmedSends(listener)
      settleUnconfirmedSend(SESSION, 'accepted')
      expect(mocks.clearDraft).toHaveBeenCalledTimes(1)
      expect(getStructuredAgentSessionSendNotice(SESSION)).toBe(ACCEPTED)
      expect(unconfirmedSendFor(SESSION)).toBeNull()
      expect(listener).toHaveBeenCalledTimes(1)
      settleUnconfirmedSend(SESSION, 'accepted')
      expect(mocks.clearDraft).toHaveBeenCalledTimes(1)
      expect(listener).toHaveBeenCalledTimes(1)
    })

    it('accepted leaves a draft the person has changed', () => {
      record()
      mocks.draft = { text: 'hello again', images: [] }
      settleUnconfirmedSend(SESSION, 'accepted')
      expect(mocks.clearDraft).not.toHaveBeenCalled()
      expect(getStructuredAgentSessionSendNotice(SESSION)).toBe(ACCEPTED)
    })

    it('accepted leaves a draft carrying images that were not handed back with the message', () => {
      record()
      mocks.draft = { text: 'hello', images: [{ id: 'pasted-1' }] }
      settleUnconfirmedSend(SESSION, 'accepted')
      expect(mocks.clearDraft).not.toHaveBeenCalled()
    })

    it('absent keeps the draft and tells the person to send again', () => {
      record()
      mocks.draft = { text: 'hello', images: [] }
      settleUnconfirmedSend(SESSION, 'absent')
      expect(mocks.clearDraft).not.toHaveBeenCalled()
      expect(getStructuredAgentSessionSendNotice(SESSION)).toBe(ABSENT)
      expect(unconfirmedSendFor(SESSION)).toBeNull()
    })

    it('does nothing for a chat with no record', () => {
      settleUnconfirmedSend(SESSION, 'absent')
      expect(getStructuredAgentSessionSendNotice(SESSION)).toBeNull()
    })
  })

  describe('lost send', () => {
    it('is recorded with its id and text once the send is handed back', async () => {
      await sendAndLose('hello')
      const sent = sendCalls()[0]?.[2]
      expect(unconfirmedSendFor(SESSION)).toMatchObject({
        sessionId: SESSION,
        text: 'hello',
        clientMessageId: (sent as { envelope: { clientOperationId: string } }).envelope
          .clientOperationId
      })
    })

    it('clears the handed-back words of an avatar message once the host accepts it', async () => {
      const context = formatScreenContextEnvelope({
        windowId: 'window-1',
        label: 'Folder workspace',
        view: 'terminal',
        worktreeId: 'folder-1',
        hostId: 'remote-host',
        tab: null,
        file: null
      })
      await sendAndLose(`${context}\nhello`)
      mocks.draft = { text: 'hello', images: [] }
      settleUnconfirmedSend(SESSION, 'accepted')
      expect(mocks.clearDraft).toHaveBeenCalledTimes(1)
    })

    it('is not recorded when the host turned it away', async () => {
      mocks.call.mockResolvedValueOnce(refusedSend)
      const sent = sendStructuredAgentSessionMessage({
        sessionId: SESSION,
        target: environment,
        text: 'hello'
      })
      expect(await sent?.outcome).toBe('returned')
      expect(unconfirmedSendFor(SESSION)).toBeNull()
    })
  })

  describe('journal read', () => {
    it('settles accepted when the host holds a message under the recorded id', () => {
      record()
      settleStructuredAgentSessionSendsFromJournal(SESSION, [submission('msg-1')], [])
      expect(unconfirmedSendFor(SESSION)).toBeNull()
      expect(getStructuredAgentSessionSendNotice(SESSION)).toBe(ACCEPTED)
    })

    it('settles accepted when the host holds it as a queued card', () => {
      record()
      settleStructuredAgentSessionSendsFromJournal(SESSION, [], ['msg-1'])
      expect(getStructuredAgentSessionSendNotice(SESSION)).toBe(ACCEPTED)
    })

    it('settles absent when the host recorded it as rejected', () => {
      record()
      settleStructuredAgentSessionSendsFromJournal(SESSION, [submission('msg-1', 'rejected')], [])
      expect(getStructuredAgentSessionSendNotice(SESSION)).toBe(ABSENT)
    })

    it('does not settle accepted from a read of a host that is not connected', () => {
      record()
      settleStructuredAgentSessionSendsFromJournal(SESSION, [submission('msg-1')], [], null, {
        connected: false,
        latestPageComplete: true
      })
      expect(unconfirmedSendFor(SESSION)).not.toBeNull()
    })

    it('settles absent only from a complete read of the latest page of a connected host', () => {
      record()
      settleStructuredAgentSessionSendsFromJournal(SESSION, [submission('other')], [])
      settleStructuredAgentSessionSendsFromJournal(SESSION, [], [], null, {
        connected: true,
        latestPageComplete: false
      })
      settleStructuredAgentSessionSendsFromJournal(SESSION, [], [], null, {
        connected: false,
        latestPageComplete: true
      })
      expect(unconfirmedSendFor(SESSION)).not.toBeNull()
      settleStructuredAgentSessionSendsFromJournal(SESSION, [submission('other')], [], null, {
        connected: true,
        latestPageComplete: true
      })
      expect(unconfirmedSendFor(SESSION)).toBeNull()
      expect(getStructuredAgentSessionSendNotice(SESSION)).toBe(ABSENT)
    })

    it('does not settle absent while a send under the same id is still out', async () => {
      await sendAndLose('hello')
      const id = unconfirmedSendFor(SESSION)?.clientMessageId ?? ''
      mocks.call.mockImplementation(() => new Promise(() => {}))
      const retry = sendStructuredAgentSessionMessage({
        sessionId: SESSION,
        target: environment,
        text: 'hello'
      })
      await flush()
      expect(retry).not.toBeNull()
      settleStructuredAgentSessionSendsFromJournal(SESSION, [], [], null, {
        connected: true,
        latestPageComplete: true
      })
      expect(unconfirmedSendFor(SESSION)?.clientMessageId).toBe(id)
    })
  })

  describe('sending again while unconfirmed', () => {
    it('reuses the recorded id and asks the host to answer from its record when it advertises proof', async () => {
      await sendAndLose('hello')
      const lostId = unconfirmedSendFor(SESSION)?.clientMessageId
      mocks.call.mockResolvedValueOnce(refusedSend)
      sendStructuredAgentSessionMessage({ sessionId: SESSION, target: environment, text: 'hello' })
      await flush()
      const [first, second] = sendCalls().map((call) => call[2])
      expect(first).not.toHaveProperty('retryUnknown')
      expect(second).toMatchObject({ retryUnknown: true, envelope: { clientOperationId: lostId } })
    })

    it('sends a different message at once under a fresh id, leaving the record to settle', async () => {
      await sendAndLose('hello')
      const lost = unconfirmedSendFor(SESSION)
      mocks.call.mockResolvedValueOnce(refusedSend)
      const other = sendStructuredAgentSessionMessage({
        sessionId: SESSION,
        target: environment,
        text: 'bye'
      })
      await flush()
      expect(other).not.toBeNull()
      expect(sendCalls()[1]?.[2]).not.toHaveProperty('retryUnknown')
      expect(other?.clientMessageId).not.toBe(lost?.clientMessageId)
      expect(getStructuredAgentSessionSendNotice(SESSION)).not.toBe(CHECKING)
      expect(unconfirmedSendFor(SESSION)).toEqual(lost)
    })

    it('sends the same text with another image at once, which the host would fingerprint differently', async () => {
      mocks.supports.mockResolvedValue(false)
      await sendAndLose('hello')
      const lostId = unconfirmedSendFor(SESSION)?.clientMessageId
      mocks.call.mockResolvedValueOnce(refusedSend)
      const withImage = sendStructuredAgentSessionMessage({
        sessionId: SESSION,
        target: environment,
        text: 'hello',
        attachments: [{ path: '/tmp/shot.png', previewUri: 'blob:shot' }]
      })
      await flush()
      expect(withImage).not.toBeNull()
      expect(sendCalls()[1]?.[2]).toMatchObject({
        envelope: { clientOperationId: withImage?.clientMessageId }
      })
      expect(withImage?.clientMessageId).not.toBe(lostId)
    })

    it('sends the same text with other delivery or agent options at once under a fresh id', async () => {
      mocks.supports.mockResolvedValue(false)
      await sendAndLose('hello')
      const lostId = unconfirmedSendFor(SESSION)?.clientMessageId
      mocks.call.mockResolvedValueOnce(refusedSend)
      const queued = sendStructuredAgentSessionMessage({
        sessionId: SESSION,
        target: environment,
        text: 'hello',
        delivery: 'queue-if-active',
        options: { model: 'fast' }
      })
      await flush()
      expect(queued).not.toBeNull()
      expect(queued?.clientMessageId).not.toBe(lostId)
      expect(unconfirmedSendFor(SESSION)?.clientMessageId).toBe(lostId)
    })

    it('still reuses the recorded id for the identical message sent with the same options', async () => {
      const control = { delivery: 'queue-if-active', options: { model: 'fast' } } as const
      mocks.call.mockRejectedValueOnce(new Error('connection closed'))
      const lost = sendStructuredAgentSessionMessage({
        sessionId: SESSION,
        target: environment,
        text: 'hello',
        ...control
      })
      expect(await lost?.outcome).toBe('unconfirmed')
      await flush()
      const lostId = unconfirmedSendFor(SESSION)?.clientMessageId
      mocks.call.mockResolvedValueOnce(refusedSend)
      sendStructuredAgentSessionMessage({
        sessionId: SESSION,
        target: environment,
        text: 'hello',
        ...control
      })
      await flush()
      expect(sendCalls()[1]?.[2]).toMatchObject({
        retryUnknown: true,
        envelope: { clientOperationId: lostId }
      })
    })

    it('still resends the identical message under the recorded id after a different one went', async () => {
      await sendAndLose('hello')
      const lostId = unconfirmedSendFor(SESSION)?.clientMessageId
      mocks.call.mockResolvedValueOnce(refusedSend)
      const other = sendStructuredAgentSessionMessage({
        sessionId: SESSION,
        target: environment,
        text: 'bye'
      })
      expect(await other?.outcome).toBe('returned')
      mocks.call.mockResolvedValueOnce(refusedSend)
      sendStructuredAgentSessionMessage({ sessionId: SESSION, target: environment, text: 'hello' })
      await flush()
      expect(sendCalls()[2]?.[2]).toMatchObject({
        retryUnknown: true,
        envelope: { clientOperationId: lostId }
      })
    })

    it('hands a lost message back with the couldn’t-confirm notice and leaves the chat free', async () => {
      mocks.supports.mockResolvedValue(false)
      await sendAndLose('hello')
      expect(structuredAgentSessionSendOut(SESSION)).toBe(false)
      expect(getStructuredAgentSessionSendNotice(SESSION)).toContain(
        "Quirky couldn't confirm your message reached the agent"
      )
    })

    it('holds an identical resend behind the checking notice until the record settles when the host gives no proof', async () => {
      mocks.supports.mockResolvedValue(false)
      await sendAndLose('hello')
      expect(
        sendStructuredAgentSessionMessage({
          sessionId: SESSION,
          target: environment,
          text: 'hello'
        })
      ).toBeNull()
      expect(getStructuredAgentSessionSendNotice(SESSION)).toBe(CHECKING)
      expect(sendCalls()).toHaveLength(1)

      settleStructuredAgentSessionSendsFromJournal(SESSION, [submission('x')], [], null, {
        connected: true,
        latestPageComplete: true
      })
      expect(getStructuredAgentSessionSendNotice(SESSION)).toBe(ABSENT)
      mocks.call.mockResolvedValueOnce(refusedSend)
      expect(
        sendStructuredAgentSessionMessage({
          sessionId: SESSION,
          target: environment,
          text: 'hello'
        })
      ).not.toBeNull()
    })

    it('holds an identical resend for 30 seconds, then sends it under a fresh id and says it could not confirm', async () => {
      vi.useFakeTimers()
      mocks.supports.mockResolvedValue(false)
      await sendAndLose('hello')
      const lostId = unconfirmedSendFor(SESSION)?.clientMessageId
      const resend = () =>
        sendStructuredAgentSessionMessage({
          sessionId: SESSION,
          target: environment,
          text: 'hello'
        })
      expect(resend()).toBeNull()
      await vi.advanceTimersByTimeAsync(UNCONFIRMED_RESEND_WAIT_MS - 1)
      expect(resend()).toBeNull()
      expect(getStructuredAgentSessionSendNotice(SESSION)).toBe(CHECKING)
      await vi.advanceTimersByTimeAsync(1)
      expect(getStructuredAgentSessionSendNotice(SESSION)).toContain(
        "Quirky couldn't confirm your message reached the agent"
      )
      mocks.call.mockResolvedValueOnce(refusedSend)
      const sent = resend()
      await flush()
      expect(sent).not.toBeNull()
      expect(sent?.clientMessageId).not.toBe(lostId)
      expect(sendCalls()[1]?.[2]).not.toHaveProperty('retryUnknown')
      expect(unconfirmedSendFor(SESSION)?.clientMessageId).toBe(lostId)
    })

    it('holds an identical resend when the host could not be asked, until the record settles', async () => {
      mocks.supports.mockRejectedValue(new Error('unreachable'))
      await sendAndLose('hello')
      expect(
        sendStructuredAgentSessionMessage({
          sessionId: SESSION,
          target: environment,
          text: 'hello'
        })
      ).toBeNull()
      await flush()
      expect(getStructuredAgentSessionSendNotice(SESSION)).toBe(CHECKING)
      expect(sendCalls()).toHaveLength(1)

      settleStructuredAgentSessionSendsFromJournal(SESSION, [submission('x')], [], null, {
        connected: true,
        latestPageComplete: true
      })
      mocks.call.mockResolvedValueOnce(refusedSend)
      expect(
        sendStructuredAgentSessionMessage({
          sessionId: SESSION,
          target: environment,
          text: 'hello'
        })
      ).not.toBeNull()
    })

    it('resends under the recorded id once a host not yet heard from answers that it gives proof', async () => {
      let answer: (supported: boolean) => void = () => {}
      mocks.supports.mockImplementation(
        () =>
          new Promise<boolean>((resolve) => {
            answer = resolve
          })
      )
      mocks.call.mockRejectedValueOnce(new Error('connection closed'))
      const lost = sendStructuredAgentSessionMessage({
        sessionId: SESSION,
        target: environment,
        text: 'hello'
      })
      expect(await lost?.outcome).toBe('unconfirmed')
      const lostId = unconfirmedSendFor(SESSION)?.clientMessageId
      const resend = () =>
        sendStructuredAgentSessionMessage({
          sessionId: SESSION,
          target: environment,
          text: 'hello'
        })
      expect(resend()).toBeNull()
      answer(true)
      await flush()
      mocks.call.mockResolvedValueOnce(refusedSend)
      expect(resend()).not.toBeNull()
      await flush()
      expect(sendCalls()[1]?.[2]).toMatchObject({
        retryUnknown: true,
        envelope: { clientOperationId: lostId }
      })
    })
  })
})
