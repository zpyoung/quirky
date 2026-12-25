import './unused-default-rpc-methods.test-fixture'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/structured-agent-session-registry'
import { installHostWithLimitedChat } from '../../native-chat/limited-chat-session-test-support'
import type { QuirkyRuntimeService } from '../quirky-runtime'
import { defineMethod } from './core'
import { RpcDispatcher } from './dispatcher'

const LIMITED = 'agent-session-0123456789abcdef0123456789abcdef'
const OTHER = 'agent-session-fedcba9876543210fedcba9876543210'

const handler = vi.fn(() => ({ done: true }))
const methods = ['terminal.create', 'plugins.list', 'plugins.tools'].map((name) =>
  defineMethod({ name, permission: 'workspace', params: z.looseObject({}), handler })
)

beforeEach(() => {
  handler.mockClear()
  installHostWithLimitedChat(LIMITED)
})
afterEach(() => setStructuredAgentSessionHost(null))

function call(method: string, params: object, agentSessionId = LIMITED) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the dispatcher reads only the runtime's ID for these methods.
  const runtime = { getRuntimeId: () => 'runtime-a' } as QuirkyRuntimeService
  return new RpcDispatcher({ runtime, methods }).dispatch({
    id: 'request-a',
    authToken: 'token-a',
    method,
    params,
    orchestrationCompatibilityEvidence: { agentSessionId }
  })
}

const toolCall = (pluginKey: string, name: string) => ({
  pluginKey,
  projectKey: 'project:a',
  request: { method: 'call', name, arguments: {} }
})

it.each([
  ['a new terminal', 'terminal.create', {}],
  ['another tool of the pipelines plugin', 'plugins.tools', toolCall('quirky.pipelines', 'run')],
  [
    "another plugin's tool of the same name",
    'plugins.tools',
    toolCall('lab.other', 'stage_advance')
  ]
])("refuses %s from a limited chat's agent and does nothing", async (_name, method, params) => {
  expect(await call(method, params)).toMatchObject({
    ok: false,
    error: { code: 'caller_not_allowed' }
  })
  expect(handler).not.toHaveBeenCalled()
  expect(await call(method, params, OTHER)).toMatchObject({ ok: true })
})

it.each([
  ['the plugin list', 'plugins.list', {}],
  ['stage_advance', 'plugins.tools', toolCall('quirky.pipelines', 'stage_advance')],
  ['stage_verdict', 'plugins.tools', toolCall('quirky.pipelines', 'stage_verdict')]
])("passes %s from a limited chat's agent, so its stage can end", async (_name, method, params) => {
  expect(await call(method, params)).toMatchObject({ ok: true })
})
