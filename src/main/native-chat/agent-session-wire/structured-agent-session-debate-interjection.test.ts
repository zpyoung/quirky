// An owner's message in a chat running a debate is shown and kept as an interjection: it starts no
// turn of its own, and the debate hands it to both sides at their next turns.

import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import type { StructuredAgentSessionHost } from './structured-agent-session-host'
import type { StructuredAgentSessionAdapter } from './structured-agent-session-adapter'
import { newestOwnerMessageId } from '../consult/consult-budget'
import { NOTHING_WORKS } from '../consult/lead-replacement.test-support'
import {
  attach,
  CALLER,
  envelope,
  hostTestState
} from './structured-agent-session-host-test-harness'
import {
  HOST_TEST_SESSION as SESSION,
  hostTestMessage
} from './structured-agent-session-host-test-data'

let host: StructuredAgentSessionHost
let dispatch: Mock<StructuredAgentSessionAdapter['dispatch']>
let debateRunning: boolean

beforeEach(() => {
  ;({ host, dispatch } = hostTestState())
  debateRunning = true
  host.consultLifecycle = {
    beforeRewind: vi.fn(),
    leadClosed: vi.fn(),
    replacement: NOTHING_WORKS,
    debateRunning: (sessionId) => debateRunning && sessionId === SESSION
  }
})

function ownerSend(text: string) {
  const body = hostTestMessage(text)
  return { envelope: envelope('agentSession.send', { body }), body, userSend: true as const }
}

describe('a send during a debate (SC-23)', () => {
  it("records the owner's message in the chat, accepted, without handing it to the agent", async () => {
    await attach()
    const send = ownerSend('Assume up to 40 worktrees per repo')

    const result = await host.send(CALLER, send)
    const replay = await host.send(CALLER, send)

    expect(result).toMatchObject({
      ok: true,
      value: { submission: { dispatchState: 'accepted' } }
    })
    expect(replay).toMatchObject({ ok: true, value: { submission: { dispatchState: 'accepted' } } })
    const { items } = await host.journalSnapshot(SESSION)
    expect(newestOwnerMessageId(items)).not.toBeNull()
    expect(items.filter((item) => item.body.kind === 'message')).toHaveLength(1)
    // a later ordinary send runs the delivery loop, which must hand over only that one
    debateRunning = false
    const after = ownerSend('after the debate')
    await host.send(CALLER, after)
    await vi.waitFor(() => expect(dispatch).toHaveBeenCalledTimes(1))
    expect(JSON.stringify(dispatch.mock.calls[0])).toContain('after the debate')
    expect(JSON.stringify(dispatch.mock.calls[0])).not.toContain('40 worktrees')
  })

  it('sends as usual once no debate runs, and for a message that is not a person sending', async () => {
    await attach()
    await host.send(CALLER, {
      ...ownerSend('from the runner'),
      userSend: undefined
    })
    debateRunning = false
    await host.send(CALLER, ownerSend('after the debate'))

    await vi.waitFor(() => expect(dispatch).toHaveBeenCalledTimes(2))
  })
})
