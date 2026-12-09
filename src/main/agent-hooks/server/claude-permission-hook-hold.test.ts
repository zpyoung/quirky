import { once } from 'node:events'
import { createServer } from 'node:http'
import { describe, expect, it, vi } from 'vitest'
import type { AgentHookEventPayload } from '../../../shared/agent-hook-listener/listener-event'
import { AgentHookServer } from '../server'
import {
  CLAUDE_PERMISSION_HOOK_HEADER,
  CLAUDE_PERMISSION_HOOK_VERSION,
  CLAUDE_PERMISSION_PREFLIGHT_PATH,
  ClaudePermissionHookTransport,
  type ClaudePermissionHookChannel
} from './claude-permission-hook-hold'

const EVENT: AgentHookEventPayload = {
  source: 'claude',
  paneKey: 'worker:75dc79be-2044-4812-a46b-6646e6ccbdd7',
  hookEventName: 'PermissionRequest',
  connectionId: null,
  agentPresence: {
    agent: 'claude',
    process: { pid: 123, platform: 'darwin', startTime: 'initial' }
  },
  payload: { agentType: 'claude', state: 'waiting', prompt: '', toolName: 'Edit' },
  toolUseId: 'toolu_1'
}

async function withListener(
  run: (args: {
    transport: ClaudePermissionHookTransport
    url: string
    held: Promise<ClaudePermissionHookChannel>
    retire: () => void
  }) => Promise<void>
): Promise<void> {
  const transport = new ClaudePermissionHookTransport()
  const { promise: held, resolve } = Promise.withResolvers<ClaudePermissionHookChannel>()
  const retire = vi.fn()
  transport.set({
    canHold: () => true,
    admit: (_event, open) => {
      resolve(open())
      return true
    },
    observe: () => false,
    retire
  })
  const server = createServer((request, response) => {
    const raw = {
      hook_event_name: 'PermissionRequest',
      tool_name: 'Edit',
      permission_mode: request.url === '/plan' ? 'plan' : 'default'
    }
    if (!transport.accept(request, response, EVENT, EVENT, raw)) {
      response.writeHead(204).end()
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const address = server.address()
    if (!address || typeof address === 'string') {
      throw new Error('No loopback HTTP port')
    }
    await run({ transport, url: `http://127.0.0.1:${address.port}`, held, retire })
  } finally {
    transport.set(null)
    server.close()
    server.closeAllConnections()
  }
}

const decisionHeaders = { [CLAUDE_PERMISSION_HOOK_HEADER]: CLAUDE_PERMISSION_HOOK_VERSION }

describe('Claude permission hook HTTP hold', () => {
  it('keeps the long path closed when approvals are off, and authenticates the opt-in probe', async () => {
    const server = new AgentHookServer()
    const admit = vi.fn(() => false)
    let enabled = false
    server.setClaudePermissionHolds({
      canHold: () => enabled,
      admit,
      observe: () => false,
      retire: () => undefined
    })
    await server.start({ env: 'production' })
    try {
      const env = server.buildPtyEnv()
      const probe = (token: string) =>
        fetch(`http://127.0.0.1:${env.QUIRKY_AGENT_HOOK_PORT}${CLAUDE_PERMISSION_PREFLIGHT_PATH}`, {
          method: 'POST',
          headers: { 'X-Quirky-Agent-Hook-Token': token }
        })
      expect((await probe(env.QUIRKY_AGENT_HOOK_TOKEN)).status).toBe(404)
      enabled = true
      expect((await probe('not-the-token')).status).toBe(403)
      expect((await probe(env.QUIRKY_AGENT_HOOK_TOKEN)).status).toBe(204)
      expect(admit).not.toHaveBeenCalled()
    } finally {
      server.stop()
    }
  })
  it('returns one allow-once reply without a permission or input update', async () => {
    await withListener(async ({ url, held, retire }) => {
      const response = fetch(url, { method: 'POST', headers: decisionHeaders })
      const channel = await held
      expect(await channel.answer('allow')).toBe(true)
      expect(await channel.answer('deny')).toBe(false)
      expect(await (await response).json()).toEqual({
        hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } }
      })
      expect(retire).toHaveBeenCalledExactlyOnceWith(EVENT.paneKey)
    })
  })

  it('returns neutral JSON at shutdown, and never holds old hooks or plan requests', async () => {
    await withListener(async ({ transport, url, held, retire }) => {
      expect((await fetch(url, { method: 'POST' })).status).toBe(204)
      expect(
        (await fetch(`${url}/plan`, { method: 'POST', headers: decisionHeaders })).status
      ).toBe(204)
      const response = fetch(url, { method: 'POST', headers: decisionHeaders })
      const channel = await held
      transport.drain()
      expect(await (await response).text()).toBe('{}')
      expect(await channel.answer('allow')).toBe(false)
      expect(retire).toHaveBeenCalledExactlyOnceWith(EVENT.paneKey)
    })
  })
})
