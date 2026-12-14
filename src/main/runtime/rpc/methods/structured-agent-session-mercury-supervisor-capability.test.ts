// The Mercury supervisor's chats reach only clients that advertise its chat capability: an older
// client neither lists the agent, asks whether it can create one, creates one, nor reads one.

import '../unused-default-rpc-methods.test-fixture'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { STRUCTURED_AGENT_SESSION_REGISTERED_AGENTS_RUNTIME_CAPABILITY } from '../../../../shared/protocol-version'
import {
  CURSOR_HERMES_CHAT_CAPABILITY,
  KIMI_COPILOT_CHAT_CAPABILITY,
  MERCURY_SUPERVISOR_CHAT_CAPABILITY
} from '../../../../shared/structured-agent-session-surface-capabilities'
import { MERCURY_SUPERVISOR_AGENT } from '../../../../shared/mercury-profiles'
import { computeAgentSessionPayloadFingerprint } from '../../../../shared/agent-session-mutation-envelope'
import { DESKTOP_RENDERER_RUNTIME_CLIENT_CAPABILITIES } from '../../../ipc/desktop-renderer-runtime-capabilities'
import { STRUCTURED_AGENT_SESSION_AGENTS_METHODS } from './structured-agent-session-agents'
import {
  call,
  clearStructuredHostStub,
  envelope,
  hostCalls,
  installStructuredHostStub,
  runtimeCalls,
  SESSION,
  STRUCTURED_CLIENT
} from './structured-agent-session-rpc.test-fixture'

const OLD_CLIENT = {
  ...STRUCTURED_CLIENT,
  clientCapabilities: [
    ...STRUCTURED_CLIENT.clientCapabilities,
    STRUCTURED_AGENT_SESSION_REGISTERED_AGENTS_RUNTIME_CAPABILITY,
    KIMI_COPILOT_CHAT_CAPABILITY,
    CURSOR_HERMES_CHAT_CAPABILITY
  ]
}
const MERCURY_CLIENT = {
  ...OLD_CLIENT,
  clientCapabilities: [...OLD_CLIENT.clientCapabilities, MERCURY_SUPERVISOR_CHAT_CAPABILITY]
}
const UNSUPPORTED = { message: expect.stringContaining('structured_agent_session_unsupported') }

beforeEach(installStructuredHostStub)
afterEach(clearStructuredHostStub)

async function listed(client: Parameters<typeof call>[2]): Promise<string[]> {
  const reply = await call(
    'agentSession.agents',
    {},
    client,
    {},
    STRUCTURED_AGENT_SESSION_AGENTS_METHODS
  )
  const agents: unknown =
    reply && typeof reply === 'object'
      ? Reflect.get(Reflect.get(reply, 'result') ?? {}, 'agents')
      : null
  return Array.isArray(agents)
    ? agents.map((entry: unknown) => String(Reflect.get(Object(entry), 'agent')))
    : []
}

describe('Mercury supervisor chat capability', () => {
  it('lists the supervisor only to a client that renders its chats, the current desktop included', async () => {
    expect(await listed(OLD_CLIENT)).not.toContain(MERCURY_SUPERVISOR_AGENT)
    expect(await listed(MERCURY_CLIENT)).toContain(MERCURY_SUPERVISOR_AGENT)
    expect(DESKTOP_RENDERER_RUNTIME_CLIENT_CAPABILITIES).toContain(
      MERCURY_SUPERVISOR_CHAT_CAPABILITY
    )
  })

  it('refuses an older client its create support and create before the runtime is asked', async () => {
    const support = { worktree: 'id:workspace-1', agent: MERCURY_SUPERVISOR_AGENT }
    expect(await call('agentSession.createSupport', support, OLD_CLIENT)).toMatchObject({
      ok: false,
      error: UNSUPPORTED
    })
    expect(runtimeCalls.getStructuredAgentSessionCreateSupport).not.toHaveBeenCalled()

    const create = {
      envelope: envelope({
        expectedRuntimeFence: null,
        payloadFingerprint: computeAgentSessionPayloadFingerprint({
          method: 'agentSession.create',
          sessionId: SESSION,
          fields: { worktree: 'id:workspace-1', agent: MERCURY_SUPERVISOR_AGENT }
        })
      }),
      worktree: 'id:workspace-1',
      agent: MERCURY_SUPERVISOR_AGENT
    }
    expect(await call('agentSession.create', create, OLD_CLIENT)).toMatchObject({
      ok: false,
      error: UNSUPPORTED
    })
    expect(runtimeCalls.resolveStructuredAgentSessionCreateIntent).not.toHaveBeenCalled()
    expect(hostCalls.attach).not.toHaveBeenCalled()

    // a client that advertises it reaches the host, whose adapter then decides by binding
    expect(await call('agentSession.createSupport', support, MERCURY_CLIENT)).toMatchObject({
      ok: true
    })
  })

  it("withholds a supervisor chat's history from an older client", async () => {
    hostCalls.sessionAgent.mockReturnValue(MERCURY_SUPERVISOR_AGENT)
    expect(
      await call('agentSession.history', { sessionId: SESSION, direction: 'tail' }, OLD_CLIENT)
    ).toMatchObject({ ok: false, error: UNSUPPORTED })
    expect(hostCalls.history).not.toHaveBeenCalled()
    expect(
      await call('agentSession.history', { sessionId: SESSION, direction: 'tail' }, MERCURY_CLIENT)
    ).toMatchObject({ ok: true })
  })
})
