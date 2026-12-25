// Who may read and change what a chat's project has learned.

import { afterEach, expect, it, vi } from 'vitest'
import type { StructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/structured-agent-session-host'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/structured-agent-session-registry'
import { STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY } from '../../../../shared/protocol-version'
import type { RpcContext } from '../core'
import { STRUCTURED_AGENT_SESSION_KNOWLEDGE_METHODS } from './structured-agent-session-knowledge'

const [read, change] = STRUCTURED_AGENT_SESSION_KNOWLEDGE_METHODS
const DELETE = { sessionId: 'chat-1', change: { kind: 'delete', id: 'kn_entry-01' } } as const

const caller = (more: Partial<RpcContext>): RpcContext =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the host is installed, so the handlers read only who calls.
  ({ runtime: {}, ...more }) as unknown as RpcContext
const PAIRED = {
  caller: { kind: 'paired-device', deviceId: 'device-1' },
  clientCapabilities: [STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY]
} as const

function installHost() {
  const projectKnowledge = { read: vi.fn(async () => 'read'), change: vi.fn(async () => 'changed') }
  setStructuredAgentSessionHost(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the two handlers reach only the chat's agent and its project's knowledge.
    { projectKnowledge, sessionAgent: () => 'claude' } as unknown as StructuredAgentSessionHost
  )
  return projectKnowledge
}
afterEach(() => setStructuredAgentSessionHost(null))

it.each([
  ['the desktop', caller({ caller: { kind: 'desktop' } })],
  ['a paired phone', caller({ ...PAIRED, clientKind: 'mobile' })],
  ['a paired desktop', caller({ ...PAIRED, clientKind: 'runtime' })]
])('serves a person on %s', async (_who, context) => {
  installHost()
  await expect(read.handler({ sessionId: 'chat-1' }, context)).resolves.toBe('read')
  await expect(change.handler(DELETE, context)).resolves.toBe('changed')
})

it.each([
  ['a script or an agent on this computer', caller({ caller: { kind: 'local-cli' } })],
  ['a caller nobody named', caller({})],
  [
    'an agent’s own session',
    caller({
      caller: { kind: 'desktop' },
      publicCaller: { kind: 'agent-session', label: 'chat-1', agentSessionId: 'chat-1' }
    })
  ]
])('refuses %s, which could name any project’s chat', async (_who, context) => {
  const knowledge = installHost()
  await expect(read.handler({ sessionId: 'chat-1' }, context)).rejects.toMatchObject({
    code: 'unauthorized'
  })
  await expect(change.handler(DELETE, context)).rejects.toMatchObject({ code: 'unauthorized' })
  expect(knowledge.read).not.toHaveBeenCalled()
  expect(knowledge.change).not.toHaveBeenCalled()
})
