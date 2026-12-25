import { describe, expect, it, vi } from 'vitest'
import {
  PI_STRUCTURED_DIALOGS_RUNTIME_CAPABILITY,
  STRUCTURED_AGENT_SESSION_REGISTERED_AGENTS_RUNTIME_CAPABILITY,
  STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY
} from '../../../../shared/protocol-version'
import { STRUCTURED_AGENT_RUNTIME_REGISTRATIONS } from '../../structured-agent-runtime-registrations'
import { PLUGIN_AGENTS_CLIENT_CAPABILITY } from '../../../../shared/structured-agent-session-surface-capabilities'
import { structuredAgentRoster } from '../../structured-agent-roster'
import { testPluginRegistration } from '../../structured-agent-roster.test-support'
import type { StructuredAgentAvailabilityReader } from '../../structured-agent-availability'
import type { RpcContext } from '../core'
import { STRUCTURED_AGENT_SESSION_AGENTS_METHODS } from './structured-agent-session-agents'

const [method, availability] = STRUCTURED_AGENT_SESSION_AGENTS_METHODS

const ensureStructuredAgentSessionHost = vi.fn(async () => {
  throw new Error('the journal would not open')
})

function context(overrides: Partial<RpcContext>): RpcContext {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only the caller's capabilities; the runtime stub proves it never installs the host.
  return { runtime: { ensureStructuredAgentSessionHost }, ...overrides } as unknown as RpcContext
}

describe('agentSession.agents', () => {
  it("lists this build's registered agents without installing the host", async () => {
    const ctx = context({})

    const result = await method.handler({}, ctx)

    expect(result.agents.map(({ agent }) => agent)).toEqual(
      STRUCTURED_AGENT_RUNTIME_REGISTRATIONS.map(({ definition }) => definition.agent)
    )
    expect(result.agents.map(({ agent }) => agent)).toContain('opencode')
    expect(ensureStructuredAgentSessionHost).not.toHaveBeenCalled()
  })

  it('still refuses a remote client that cannot read structured sessions', async () => {
    await expect(
      method.handler({}, context({ clientKind: 'mobile', clientCapabilities: [] }))
    ).rejects.toMatchObject({ refusal: { code: 'structured_agent_session_unsupported' } })
    await expect(
      method.handler(
        {},
        context({
          clientKind: 'mobile',
          clientCapabilities: [STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY]
        })
      )
    ).resolves.toMatchObject({ agents: expect.any(Array) })
  })
})

describe('plugin agent rows', () => {
  const AGENT = 'pi-bolt-p0123456789'
  const ICON = 'data:image/png;base64,AAAA'
  // What a client needs to open a plugin's pi-rpc chat at all.
  const reader = [
    STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY,
    STRUCTURED_AGENT_SESSION_REGISTERED_AGENTS_RUNTIME_CAPABILITY,
    PI_STRUCTURED_DIALOGS_RUNTIME_CAPABILITY
  ]

  async function frameFor(clientCapabilities: string[]) {
    const read = (publish: StructuredAgentAvailabilityReader) => {
      publish([{ agent: AGENT, state: 'refused', detail: { kind: 'program-missing' } }])
      return () => {}
    }
    const emit = vi.fn()
    await availability.handler(
      {},
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the stream reaches only the subscription and cleanup registration.
      {
        runtime: {
          subscribeStructuredAgentAvailability: read,
          registerSubscriptionCleanup: () => {}
        },
        clientKind: 'mobile',
        clientCapabilities
      } as unknown as RpcContext,
      emit
    )
    return emit.mock.calls[0]?.[0]
  }

  it('carry the name and plugin, and the icon only to a client that draws it', async () => {
    structuredAgentRoster.add(testPluginRegistration(AGENT, { icon: ICON }))
    try {
      const row = async (context_: Partial<RpcContext>) =>
        (await method.handler({}, context(context_))).agents.find(({ agent }) => agent === AGENT)

      expect(await row({})).toMatchObject({
        displayName: 'Pi-Bolt',
        icon: ICON,
        plugin: { key: 'acme.bolt', name: 'Bolt' },
        driver: 'pi-rpc',
        fullAccessOnly: true
      })
      const older = await row({ clientKind: 'mobile', clientCapabilities: reader })
      expect(older?.displayName).toBe('Pi-Bolt')
      expect(older?.icon).toBeUndefined()
    } finally {
      await structuredAgentRoster.remove(AGENT)
    }
  })

  it.each([
    ['pi-rpc', true],
    ['pi-durable', true],
    ['acp', undefined]
  ] as const)('on %s say whether Full access is the only mode', async (driver, fullAccessOnly) => {
    structuredAgentRoster.add(testPluginRegistration(AGENT, { driver }))
    try {
      const { agents } = await method.handler({}, context({}))
      const row = agents.find(({ agent }) => agent === AGENT)
      expect([row?.driver, row?.fullAccessOnly]).toEqual([driver, fullAccessOnly])
    } finally {
      await structuredAgentRoster.remove(AGENT)
    }
  })

  it('send the roster revision, and why it cannot start only to a client that reads it', async () => {
    const revision = structuredAgentRoster.revision()

    expect(await frameFor(reader)).toEqual({
      type: 'availability',
      agents: [{ agent: AGENT, state: 'refused' }],
      rosterRevision: revision
    })
    expect(await frameFor([...reader, PLUGIN_AGENTS_CLIENT_CAPABILITY])).toMatchObject({
      agents: [{ detail: { kind: 'program-missing' } }]
    })
  })
})
