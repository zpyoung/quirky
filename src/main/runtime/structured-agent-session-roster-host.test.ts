import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentSessionAcquisitionRootExitObservedError } from '../native-chat/agent-session-wire/structured-agent-session-adapter'
import { StructuredAgentRegistry } from '../native-chat/agent-session-wire/structured-agent-registry'
import { StructuredAgentSessionAdapterRouter } from '../native-chat/agent-session-wire/structured-agent-session-adapter-router'

const order: string[] = []
vi.mock('./structured-agent-chat-stop', () => ({
  stopStructuredAgentChats: vi.fn(async () => {
    order.push('stop')
  })
}))

import { createStructuredAgentSessionRosterHost } from './structured-agent-session-roster-host'
import {
  TEST_PI_AGENT,
  testAdapter,
  testPluginRegistration
} from './structured-agent-roster.test-support'

beforeEach(() => {
  order.length = 0
})

function rosterHost(records: unknown[] = []) {
  const agents = new StructuredAgentRegistry([])
  const host = createStructuredAgentSessionRosterHost({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the test registration builds its adapter from nothing.
    context: {} as never,
    agents,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only a record's provider and handle chain are read.
    listRecords: () => records as never
  })
  return { agents, host }
}

describe("the session host's side of the roster", () => {
  it('stops the chats, closes the adapter, then drops the agent', async () => {
    const { agents, host } = rosterHost()
    const adapter = testAdapter()
    adapter.closeAll = async () => {
      order.push(agents.registration(TEST_PI_AGENT) ? 'close registered' : 'close dropped')
    }
    host.mount({ ...testPluginRegistration(), createAdapter: () => adapter })

    await host.unmount(TEST_PI_AGENT)

    expect(order).toEqual(['stop', 'close registered'])
    expect(agents.registration(TEST_PI_AGENT)).toBeNull()
  })

  it('removes a plugin agent whose process exited before its close finished', async () => {
    const { agents, host } = rosterHost()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const adapter = testAdapter()
    let failure: Error = new AgentSessionAcquisitionRootExitObservedError(new Error('root exit'))
    adapter.closeAll = async () => {
      throw failure
    }
    host.mount({ ...testPluginRegistration(), createAdapter: () => adapter })

    await host.closeAll()
    failure = new Error('still running')
    await expect(host.unmount(TEST_PI_AGENT)).rejects.toThrow('still running')
    expect(agents.registration(TEST_PI_AGENT)).not.toBeNull()

    failure = new AgentSessionAcquisitionRootExitObservedError(new Error('root exit'))
    await host.unmount(TEST_PI_AGENT)
    expect(agents.registration(TEST_PI_AGENT)).toBeNull()
    warn.mockRestore()
  })

  it('leaves nothing behind for a declaration its adapter cannot honour', async () => {
    const { agents, host } = rosterHost()
    const registration = testPluginRegistration()

    expect(() =>
      host.mount({
        ...registration,
        definition: {
          ...registration.definition,
          capabilities: { ...registration.definition.capabilities, compact: true }
        }
      })
    ).toThrow('no compact for')

    expect(agents.registrations()).toEqual([])
    await host.closeAll()
  })

  it('names the driver that wrote a stored chat of an agent', () => {
    const { host } = rosterHost([
      { provider: TEST_PI_AGENT, providerHandleChain: [{ handle: { transport: 'jsonl-rpc' } }] }
    ])

    expect(host.storedDriver(TEST_PI_AGENT)).toBe('pi-rpc')
    expect(host.storedDriver('other-p0123456789')).toBeNull()
  })

  it('lets the router reach an agent added after it was built, and hear its commands', () => {
    const { agents, host } = rosterHost()
    const router = new StructuredAgentSessionAdapterRouter(agents, () => host.closeAll())
    const stop = vi.fn()
    const onChange = vi.fn(() => stop)
    const release = router.atRestCommands.onChange(() => {})
    host.mount({
      ...testPluginRegistration(),
      createAdapter: () => ({
        ...testAdapter(),
        atRestCommands: { read: () => undefined, onChange }
      })
    })

    expect(onChange).toHaveBeenCalledTimes(1)
    release()
    expect(stop).toHaveBeenCalledTimes(1)
  })

  it('answers a transcript subscription for a chat with no live agent', async () => {
    const { agents, host } = rosterHost()
    const router = new StructuredAgentSessionAdapterRouter(agents, () => host.closeAll())
    const onFrame = vi.fn()

    await router.subscribeSubagentTranscript({ sessionId: 's', runId: 'r', onFrame })

    expect(onFrame).toHaveBeenCalledWith({ type: 'ended', reason: 'session-closed' })
  })
})
