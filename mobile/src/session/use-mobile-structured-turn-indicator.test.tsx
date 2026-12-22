import { act } from 'react-test-renderer'
import { describe, expect, it, vi } from 'vitest'
import type { AgentJournalRenderItem } from '../../../src/shared/agent-session-journal-types'
import type { AgentSessionTurnActivity } from '../../../src/shared/agent-session-wire'
import { rpcOk } from '../test-support/rpc-test-client'
import type { RpcResponse } from '../transport/types'
import { journalSnapshot, structuredSessionHost } from './mobile-structured-session.test-fixture'

function journalItem(
  sequence: number,
  body: AgentJournalRenderItem['body']
): AgentJournalRenderItem {
  return { itemId: `item-${sequence}`, revision: 1, sequence, observedAt: sequence, body }
}

const runningTurn = journalItem(1, { kind: 'turn', turnId: 'turn-1', state: 'running' })
const reasoning = journalItem(2, {
  kind: 'message',
  role: 'reasoning',
  blocks: [{ type: 'text', text: 'Weighing two approaches' }]
})
const NOT_STOPPING = { stopping: false, stopRequestInFlight: false }

function turnSnapshot(items: AgentJournalRenderItem[], activity?: AgentSessionTurnActivity) {
  return { ...journalSnapshot(items, items.length), ...(activity ? { activity } : {}) }
}

/** A host whose Stop request stays in flight until the test answers it. */
function stopHost() {
  let resolveStop: (reply: RpcResponse) => void = () => undefined
  const stop = new Promise<RpcResponse>((resolve) => (resolveStop = resolve))
  const host = structuredSessionHost({ 'agentSession.cancel': () => stop })
  const answerStop = () =>
    act(async () => resolveStop(rpcOk({ ok: true, value: { cancelled: true } })))
  return { host, answerStop }
}

/** What the one live indicator row reads, resolved off the session journal. */
describe('useMobileStructuredAgentSession turn indicator', () => {
  async function mountTurn(items = [runningTurn], activity?: AgentSessionTurnActivity) {
    const { host, answerStop } = stopHost()
    const hook = await host.mount({}, turnSnapshot(items, activity))
    return { hook, answerStop }
  }

  it('reads the live turn as reasoning while reasoning is its newest content', async () => {
    const { hook } = await mountTurn([runningTurn, reasoning])

    expect(hook.current.turnIndicator).toEqual({
      thinking: true,
      activityText: null,
      ...NOT_STOPPING
    })
  })

  it('hands the row the provider copy once real content ends the reasoning', async () => {
    const { hook } = await mountTurn(
      [
        runningTurn,
        reasoning,
        journalItem(3, {
          kind: 'tool-call',
          name: 'shell',
          input: { command: 'pnpm lint' },
          state: 'running'
        }),
        journalItem(4, { kind: 'status', text: 'Context compacted' })
      ],
      { turnId: 'turn-1', text: 'Updating the plan' }
    )

    expect(hook.current.turnIndicator).toEqual({
      thinking: false,
      activityText: 'Updating the plan',
      ...NOT_STOPPING
    })
  })

  it("reads Stopping from this phone's own Stop until its request answers", async () => {
    const { hook, answerStop } = await mountTurn()
    expect(hook.current.turnIndicator.stopping).toBe(false)

    act(() => hook.current.cancel())
    // This host does not queue sends: a message sent now is held by the host until the stop lands.
    expect(hook.current.turnIndicator).toMatchObject({
      stopping: true,
      stopRequestInFlight: true,
      afterStop: 'send'
    })

    await answerStop()
    await vi.waitFor(() => expect(hook.current.turnIndicator.stopping).toBe(false))
  })

  it('never reads a journal status row as the live activity', async () => {
    const { hook } = await mountTurn([
      runningTurn,
      journalItem(2, {
        kind: 'status',
        tone: 'warning',
        text: 'Claude hit a temporary problem and is retrying.'
      })
    ])

    expect(hook.current.turnIndicator).toEqual({
      thinking: false,
      activityText: null,
      ...NOT_STOPPING
    })
  })
})

/** The phone's chat reads the host's "Stopping…" from the status stream the desktop chat reads. */
describe("useMobileStructuredAgentSession and the host's Stopping", () => {
  async function mount({ statusFeed = true } = {}) {
    // A fresh client per test: the status stream is one per client for its life.
    const { host, answerStop } = stopHost()
    const hook = await host.mount(
      {
        hostSupport: {
          promptCancel: false,
          questionAnswers: false,
          queuedMessages: false,
          queuedCommands: false,
          quietRepeatedStop: false,
          statusFeed,
          sendOptions: false,
          conversationStop: false,
          permissionModes: false,
          itemDetail: false,
          phoneAttachments: false
        }
      },
      turnSnapshot([runningTurn])
    )
    const hostSays = (sessionId: string, stopping: boolean) =>
      host.emitOn('agentSession.subscribeStatus', {
        type: 'status',
        session: {
          sessionId,
          workspaceId: 'workspace-a',
          agent: 'codex',
          status: 'working',
          updatedAt: 1,
          ...(stopping ? { stopping: true } : {})
        }
      })
    return { host, hook, answerStop, hostSays }
  }

  it('reads Stopping from the host with no press of its own, and keeps Stop for a repeat', async () => {
    const { hook, hostSays } = await mount()

    hostSays('session-1', true)

    expect(hook.current.turnIndicator).toMatchObject({
      stopping: true,
      stopRequestInFlight: false
    })
  })

  it("stays Stopping after this phone's own Stop answers while the host still says so", async () => {
    const { hook, hostSays, answerStop } = await mount()
    act(() => hook.current.cancel())
    hostSays('session-1', true)
    expect(hook.current.turnIndicator).toMatchObject({ stopping: true, stopRequestInFlight: true })

    await answerStop()

    await vi.waitFor(() => expect(hook.current.turnIndicator.stopRequestInFlight).toBe(false))
    expect(hook.current.turnIndicator.stopping).toBe(true)
  })

  it("never reads another session's Stopping", async () => {
    const { hook, hostSays } = await mount()

    hostSays('session-2', true)

    expect(hook.current.turnIndicator.stopping).toBe(false)
  })

  it('reads nothing from the host while the phone is not connected', async () => {
    const { hook, hostSays } = await mount()
    hostSays('session-1', true)
    expect(hook.current.turnIndicator.stopping).toBe(true)

    await hook.update({ connected: false })

    expect(hook.current.turnIndicator.stopping).toBe(false)
  })

  it('never opens the status stream on a host without the status feed', async () => {
    const { host, hook } = await mount({ statusFeed: false })

    expect(host.subscribe.mock.calls.map(([method]) => method)).not.toContain(
      'agentSession.subscribeStatus'
    )
    expect(hook.current.turnIndicator.stopping).toBe(false)
  })
})
