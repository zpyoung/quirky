// What a send does around its dispatch for a reviewable chat: the tree taken ahead of it, and the
// file change note put in front of it. Against the real handover and journal.

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { agentSessionFailureFact } from '../../../../shared/agent-session-failure'
import { agentSessionFailureWords } from '../../../../shared/agent-session-failure-words'
import { agentJournalSubmissionKey } from '../../../../shared/agent-session-journal-item-key'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalMessageItem
} from '../../../../shared/agent-session-journal-types'
import { agentJournalTurnBody } from '../../../../shared/agent-session-turn-record'
import { codexProviderHandle } from '../../../../shared/agent-session-provider-handle-encoding'
import { createTrackedJournalOpener } from '../../agent-session-journal/journal-host-database-test-support'
import type {
  AgentSessionDispatchOutcome,
  StructuredAgentSessionAdapter
} from '../../agent-session-wire/structured-agent-session-adapter'
import { NO_STRUCTURED_AGENTS } from '../../agent-session-wire/structured-agent-session-adapter-router-test-support'
import {
  beginSubmissionHandover,
  type AgentSessionHandoverContext
} from '../../agent-session-wire/structured-agent-session-handover'
import {
  dropLeadNote,
  forgetConsultLeadDelivery,
  queueLeadNote
} from '../../consult/consult-lead-delivery'

const SESSION = 'session-turn-send'

const ACCEPTED: AgentSessionDispatchOutcome = {
  state: 'accepted',
  providerIdentity: { provider: 'codex', threadId: 'thread-1', turnId: 'turn-1', ordinal: 0 }
}
const ADMITTED: AgentSessionDispatchOutcome = { state: 'admitted' }
const REJECTED: AgentSessionDispatchOutcome = {
  state: 'rejected',
  ...agentSessionFailureWords(agentSessionFailureFact('providerRejected'), {
    surface: 'rejection'
  })
}
const UNKNOWN: AgentSessionDispatchOutcome = { state: 'unknown', reason: 'the reply was lost' }

const journals = createTrackedJournalOpener()
let root: string | null = null

afterEach(async () => {
  forgetConsultLeadDelivery(SESSION)
  await journals.closeAll()
  if (root) {
    await rm(root, { recursive: true, force: true })
    root = null
  }
})

function message(text: string): AgentJournalMessageItem {
  return { kind: 'message', role: 'user', blocks: [{ type: 'text', text }] }
}

async function chat(options: { note?: string; noteThrows?: boolean } = {}) {
  root = await mkdtemp(join(tmpdir(), 'quirky-turn-send-'))
  const journal = await journals.open({
    identity: {
      sessionId: SESSION,
      workspaceId: 'workspace-1',
      hostId: 'local',
      agent: 'codex',
      providerHandle: codexProviderHandle('thread-1')
    },
    stateDirectory: root
  })
  const events: string[] = []
  const discard = vi.fn()
  const noteSent = vi.fn(async () => undefined)
  const dispatch = vi.fn(
    async (
      _input: Parameters<StructuredAgentSessionAdapter['dispatch']>[0]
    ): Promise<AgentSessionDispatchOutcome> => {
      events.push('dispatch')
      return ACCEPTED
    }
  )
  const captureTurnStart = vi.fn<NonNullable<AgentSessionHandoverContext['captureTurnStart']>>(
    async () => {
      await new Promise((resolve) => setTimeout(resolve, 5))
      events.push('snapshot')
      return discard
    }
  )
  const attachFileChangeNote = vi.fn<
    NonNullable<AgentSessionHandoverContext['attachFileChangeNote']>
  >((_sessionId, body) => {
    if (options.noteThrows) {
      throw new Error('note store unavailable')
    }
    const [first, ...rest] = body.blocks
    return options.note && first?.type === 'text'
      ? {
          body: {
            ...body,
            blocks: [{ type: 'text', text: `${options.note}\n\n${first.text}` }, ...rest]
          },
          markSent: noteSent
        }
      : null
  })
  const stop = new AbortController()
  const ctx: AgentSessionHandoverContext = {
    sessionId: SESSION,
    journal,
    fence: 1,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a handover reaches only dispatch here.
    adapter: { dispatch } as unknown as StructuredAgentSessionAdapter,
    agents: NO_STRUCTURED_AGENTS,
    record: () => null,
    childWork: () => undefined,
    childWorkOpen: () => false,
    now: () => 1,
    acquireAborts: {
      begin: () => ({ signal: stop.signal, abort: () => stop.abort(), end: () => undefined })
    },
    captureTurnStart,
    attachFileChangeNote
  }
  let sends = 0
  async function send(text: string, outcome: AgentSessionDispatchOutcome = ACCEPTED) {
    sends += 1
    const clientMessageId = `send-${sends}`
    await journal.appendSubmission({
      clientMessageId,
      payloadFingerprint: `fp-${sends}`,
      body: message(text),
      fence: 1
    })
    dispatch.mockImplementationOnce(async () => {
      events.push('dispatch')
      return outcome
    })
    const calls = dispatch.mock.calls.length
    const handover = await beginSubmissionHandover(
      ctx,
      journal.submission(clientMessageId)!,
      () => true
    )
    await (
      await handover!.dispatch()
    )()
    handover!.release?.()
    const block = dispatch.mock.calls[calls]?.[0].body.blocks[0]
    return { clientMessageId, dispatched: block?.type === 'text' ? block.text : null }
  }
  return {
    journal,
    send,
    events,
    stop,
    discard,
    noteSent,
    dispatch,
    captureTurnStart,
    attachFileChangeNote
  }
}

describe('the tree taken ahead of a send', () => {
  it('is written before the message reaches the agent', async () => {
    const { send, events, captureTurnStart } = await chat()

    const sent = await send('fix the retry')

    expect(events).toEqual(['snapshot', 'dispatch'])
    expect(captureTurnStart).toHaveBeenCalledWith(sent.clientMessageId, expect.anything())
  })

  it('is not taken for a message sent into a running turn', async () => {
    const { send, journal, captureTurnStart } = await chat()
    await journal.appendItem(
      { provider: 'quirky', clientMessageId: 'seed:turn' },
      agentJournalTurnBody({ turnId: 't0', state: 'running', startedAt: 1 }),
      { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )

    await send('also the tests')

    expect(captureTurnStart).not.toHaveBeenCalled()
  })

  it.each([
    ['accepted', ACCEPTED, 0],
    ['admitted', ADMITTED, 0],
    ['unknown', UNKNOWN, 0],
    ['rejected', REJECTED, 1]
  ])('of a send that is %s is dropped only if it was refused', async (_name, outcome, drops) => {
    const { send, discard } = await chat()

    await send('fix the retry', outcome)

    expect(discard).toHaveBeenCalledTimes(drops)
  })

  it('is dropped when the send is cancelled while it is being written', async () => {
    const { send, stop, discard, dispatch, captureTurnStart } = await chat()
    captureTurnStart.mockImplementationOnce(async () => {
      stop.abort()
      return discard
    })

    await send('fix the retry')

    expect(dispatch).not.toHaveBeenCalled()
    expect(discard).toHaveBeenCalledTimes(1)
  })
})

describe('the file change note', () => {
  it('goes ahead of the words for the agent only, and is marked once the send is accepted', async () => {
    const { send, journal, noteSent } = await chat({ note: 'Reverted: src/retry.ts' })

    const sent = await send('now add a test')

    expect(sent.dispatched).toBe('Reverted: src/retry.ts\n\nnow add a test')
    expect(noteSent).toHaveBeenCalledTimes(1)
    expect(journal.itemBody(agentJournalSubmissionKey(sent.clientMessageId))).toEqual(
      message('now add a test')
    )
  })

  it.each([
    ['rejected', REJECTED],
    ['unknown', UNKNOWN]
  ])('is still owed after a send that is %s', async (_name, outcome) => {
    const { send, noteSent } = await chat({ note: 'Reverted: src/retry.ts' })

    await send('now add a test', outcome)

    expect(noteSent).not.toHaveBeenCalled()
  })

  it('travels with the consult context, and both are delivered once', async () => {
    const { send, noteSent } = await chat({ note: 'Reverted: src/retry.ts' })
    queueLeadNote(SESSION, 'consult-1', 'The peer disagreed.')

    const first = await send('now add a test')
    const second = await send('and another')

    expect(first.dispatched).toBe('Reverted: src/retry.ts\n\nThe peer disagreed.\n\nnow add a test')
    expect(second.dispatched).toBe('Reverted: src/retry.ts\n\nand another')
    expect(noteSent).toHaveBeenCalledTimes(2)
  })

  it('says once that a note reached the agent, and not for one that was taken back', async () => {
    const { send } = await chat({})
    const [sent, takenBack] = [vi.fn(), vi.fn()]
    queueLeadNote(SESSION, 'results', 'The results.', sent)
    queueLeadNote(SESSION, 'told-already', 'Told some other way.', takenBack)
    dropLeadNote(SESSION, 'told-already')

    await send('now add a test', REJECTED)
    expect(sent).not.toHaveBeenCalled()
    const next = await send('now add a test')
    await send('and another')

    expect(next.dispatched).toBe('The results.\n\nnow add a test')
    expect(sent).toHaveBeenCalledOnce()
    expect(takenBack).not.toHaveBeenCalled()
  })

  it('waits for a conversational message rather than breaking a command', async () => {
    const { send, attachFileChangeNote } = await chat({ note: 'Reverted: src/retry.ts' })

    const sent = await send('/review')

    expect(sent.dispatched).toBe('/review')
    expect(attachFileChangeNote).not.toHaveBeenCalled()
  })

  it('never fails a send', async () => {
    const { send } = await chat({ noteThrows: true })

    expect((await send('now add a test')).dispatched).toBe('now add a test')
  })
})
