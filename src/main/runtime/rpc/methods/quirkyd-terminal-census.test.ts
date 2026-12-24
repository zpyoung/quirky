import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const collect = vi.hoisted(() => vi.fn())
vi.mock('../../../quirkyd/quirkyd-terminal-census', () => ({
  collectQuirkydTerminalCensus: collect
}))

import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../shared/agent-session-journal-types'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/structured-agent-session-registry'
import {
  createRestTestRig,
  foundRestTestChat,
  REST_TEST_SESSION,
  REST_TEST_THREAD,
  type RestTestRig
} from '../../../native-chat/agent-session-wire/structured-agent-session-rest-test-rig'
import { QUIRKYD_TERMINAL_CENSUS_METHODS } from './quirkyd-terminal-census'
import { TerminalUpdateAdmission } from '../../terminal/stop/terminal-update-admission'

const handler = QUIRKYD_TERMINAL_CENSUS_METHODS[0]!.handler
const idle = { liveSessions: 0, startedSinceActivation: 0, daemonProtocolVersion: 7 }

function call(
  params: Record<string, unknown>,
  released: number,
  terminalUpdateAdmission = new TerminalUpdateAdmission(async () => [])
) {
  const runtime = {
    releaseFinishedAutomationRunTerminals: vi.fn(async () => released),
    terminalUpdateAdmission
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only the runtime member faked above.
  const result = handler({ activatedAt: 1, ...params } as never, { runtime } as never)
  return { runtime, result }
}

afterEach(() => {
  vi.useRealTimers()
  collect.mockReset()
})

describe('quirkyd.terminalCensus', () => {
  it('lets an update through on a host whose only terminals are finished automation shells', async () => {
    vi.useFakeTimers()
    // Three idle run shells, closed by the release; the daemon drops them a moment later.
    collect
      .mockResolvedValueOnce({ ...idle, liveSessions: 3 })
      .mockResolvedValueOnce({ ...idle, liveSessions: 3 })
      .mockResolvedValue(idle)
    const { runtime, result } = call({ releaseFinishedAutomationTerminals: true }, 3)
    await vi.advanceTimersByTimeAsync(1_000)

    await expect(result).resolves.toEqual({ ...idle, workingChats: 0 })
    expect(runtime.releaseFinishedAutomationRunTerminals).toHaveBeenCalledOnce()
  })

  it('answers unverifiable, still closed, when a spawn started before the close never settles', async () => {
    vi.useFakeTimers()
    const admission = new TerminalUpdateAdmission(async () => [])
    await admission.admit(undefined)
    const { result } = call({ closeAdmissionForMs: 60_000 }, 0, admission)
    await vi.advanceTimersByTimeAsync(10_000)

    await expect(result).resolves.toMatchObject({
      liveSessions: null,
      admissionClosedUntil: expect.any(Number)
    })
    expect(collect).not.toHaveBeenCalled()
    expect(admission.isClosed()).toBe(true)
  })

  it('still counts terminals it may not close, and closes nothing for a plain census', async () => {
    collect.mockResolvedValue({ ...idle, liveSessions: 2 })
    const plain = call({}, 0)
    await expect(plain.result).resolves.toMatchObject({ liveSessions: 2 })
    expect(plain.runtime.releaseFinishedAutomationRunTerminals).not.toHaveBeenCalled()

    // A used or adopted shell is never released, so the update still sees it running.
    const update = call({ releaseFinishedAutomationTerminals: true }, 0)
    await expect(update.result).resolves.toMatchObject({ liveSessions: 2 })
  })
})

describe('chats a stop of quirkyd would cut off', () => {
  let rig: RestTestRig

  beforeEach(async () => {
    collect.mockResolvedValue(idle)
    rig = await createRestTestRig({ idleSweep: { intervalMs: 60 * 60_000 } })
    setStructuredAgentSessionHost(rig.host)
    await foundRestTestChat(rig)
    // The first message is handed over once the delivery that carried it settles.
    await vi.waitFor(async () =>
      expect(await call({}, 0).result).toMatchObject({ workingChats: 0 })
    )
  })

  afterEach(async () => {
    setStructuredAgentSessionHost(null)
    await rig.dispose()
  })

  it('counts a chat mid-turn, never one whose idle agent is only loaded', async () => {
    expect(rig.host.hasLoadedProviders()).toBe(true)
    const events = rig.adapter.acquire.mock.calls.at(-1)?.[0].events
    const appendTurn = async (state: 'running' | 'completed') => {
      events?.appendItem(
        { provider: 'codex', threadId: REST_TEST_THREAD, turnId: 'long-task', ordinal: 70 },
        { kind: 'turn', turnId: 'long-task', state },
        { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
      )
      await rig.host.flushStreamedEvents(REST_TEST_SESSION)
    }

    await appendTurn('running')
    // No terminal runs, so without this count the update would read the host as idle.
    await expect(
      call({ releaseFinishedAutomationTerminals: true, closeAdmissionForMs: 60_000 }, 0).result
    ).resolves.toMatchObject({ liveSessions: 0, workingChats: 1 })

    await appendTurn('completed')
    // The turn's end wakes the delivery loop, which finds nothing to hand over.
    await vi.waitFor(async () =>
      expect(await call({}, 0).result).toMatchObject({ workingChats: 0 })
    )
  })

  it('reports chats it cannot read as unknown, never as none', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const unreadable = vi.spyOn(rig.store, 'getRecord').mockImplementation(() => {
      throw new Error('record store closed')
    })
    const counted = await call({}, 0).result
    unreadable.mockRestore()
    expect(counted).toMatchObject({ liveSessions: 0, workingChats: null })
  })
})
