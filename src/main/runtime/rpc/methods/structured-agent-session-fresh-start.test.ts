// Whose press may replace a stalled agent. The start itself is checked on the real program, in
// config/scripts/pi-bolt-probe/fresh-start-cases.mjs.

import { afterEach, expect, it, vi } from 'vitest'
import type { StructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/structured-agent-session-host'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/structured-agent-session-registry'
import type { RpcContext } from '../core'
import { STRUCTURED_AGENT_SESSION_FRESH_START_METHODS } from './structured-agent-session-fresh-start'

const [preview] = STRUCTURED_AGENT_SESSION_FRESH_START_METHODS
const PERSONS_SHELL = { kind: 'terminal', label: 'terminal' } as const
const AGENT = { kind: 'agent-session', label: 'chat-1', agentSessionId: 'chat-1' } as const

afterEach(() => setStructuredAgentSessionHost(null))

async function isTakenForPerson(
  from: Partial<RpcContext>,
  terminalAgent: unknown = null
): Promise<boolean> {
  const asked = vi.fn(async (_sessionId: string, _caller: { person: boolean }) => null)
  setStructuredAgentSessionHost(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reaches only the chat's agent and its fresh starts.
    {
      freshStarts: { preview: asked },
      sessionAgent: () => 'pi'
    } as unknown as StructuredAgentSessionHost
  )
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the host is installed, so the handler reads only who calls.
  const ctx = {
    runtime: { verifiedTerminalAgent: () => terminalAgent },
    ...from
  } as unknown as RpcContext
  await preview.handler({ sessionId: 'chat-1' }, ctx)
  return asked.mock.calls[0]![1].person
}

it.each<[string, Partial<RpcContext>]>([
  ['the desktop', { caller: { kind: 'desktop' } }],
  ['a paired phone', { caller: { kind: 'paired-device', deviceId: 'phone-1' } }],
  [
    'the command line, through the public contract',
    { caller: { kind: 'local-cli' }, publicCaller: PERSONS_SHELL }
  ]
])('takes %s for a person', async (_who, from) => {
  expect(await isTakenForPerson(from)).toBe(true)
})

it.each<[string, Partial<RpcContext>, unknown?]>([
  ['an agent’s command line', { caller: { kind: 'local-cli' }, publicCaller: AGENT }],
  [
    'an agent on a paired device',
    { caller: { kind: 'paired-device', deviceId: 'device-1' }, publicCaller: AGENT }
  ],
  [
    'an agent’s own terminal',
    { caller: { kind: 'local-cli' }, publicCaller: PERSONS_SHELL },
    { agent: 'pi' }
  ],
  ['a socket call outside the public contract', { caller: { kind: 'local-cli' } }],
  ['the avatar', { caller: { kind: 'avatar', sessionId: 'avatar-1' } }],
  ['nobody it knows', {}]
])('never takes %s for a person', async (_who, from, terminalAgent) => {
  expect(await isTakenForPerson(from, terminalAgent)).toBe(false)
})
