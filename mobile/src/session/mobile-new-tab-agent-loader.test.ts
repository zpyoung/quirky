import { describe, expect, it, vi } from 'vitest'
import type { RpcClient } from '../transport/rpc-client'
import { FLOATING_WORKSPACE_WORKTREE_ID } from './floating-workspace'
import {
  STRUCTURED_AGENT_SESSION_REGISTERED_AGENTS_RUNTIME_CAPABILITY,
  WORKSPACE_ON_OTHER_RUNTIME
} from '../../../src/shared/protocol-version'
import {
  loadMobileNewTabAgentOptions,
  loadMobileNewTabOptions,
  MobileWorkspaceOnOtherRuntimeError
} from './mobile-new-tab-agent-loader'

function createClient(
  handler: (method: string, params?: unknown) => Promise<unknown>
): RpcClient & { sendRequest: ReturnType<typeof vi.fn> } {
  return {
    sendRequest: vi.fn(handler),
    subscribe: vi.fn(() => () => {})
  } as unknown as RpcClient & { sendRequest: ReturnType<typeof vi.fn> }
}

async function loadOptions(
  args: Parameters<typeof loadMobileNewTabAgentOptions>[0]
): Promise<unknown[]> {
  return (await loadMobileNewTabAgentOptions(args)).options
}

async function loadEntries(args: Parameters<typeof loadMobileNewTabOptions>[0]) {
  return (await loadMobileNewTabOptions(args)).options
}

describe('mobile new-tab agent loading', () => {
  it('detects agents locally for the floating workspace without listing repos', async () => {
    const client = createClient(async (method) => {
      if (method === 'settings.get') {
        return {
          ok: true,
          result: { settings: { defaultTuiAgent: 'codex', disabledTuiAgents: [] } }
        }
      }
      if (method === 'preflight.detectAgents') {
        return { ok: true, result: ['claude', 'codex'] }
      }
      throw new Error(`unexpected request: ${method}`)
    })

    await expect(
      loadOptions({
        client,
        worktreeId: FLOATING_WORKSPACE_WORKTREE_ID
      })
    ).resolves.toEqual([
      { agent: 'codex', label: 'Codex' },
      { agent: 'claude', label: 'Claude' }
    ])
    expect(client.sendRequest.mock.calls.map(([method]) => method)).toEqual([
      'preflight.detectAgents',
      'settings.get'
    ])
  })

  it('detects agents through the worktree repo connection for SSH sessions', async () => {
    const client = createClient(async (method, params) => {
      if (method === 'settings.get') {
        return { ok: true, result: { settings: {} } }
      }
      if (method === 'repo.list') {
        return { ok: true, result: { repos: [{ id: 'repo-1', connectionId: 'ssh-1' }] } }
      }
      if (method === 'preflight.detectRemoteAgents') {
        expect(params).toEqual({ connectionId: 'ssh-1' })
        return { ok: true, result: ['claude'] }
      }
      throw new Error(`unexpected request: ${method}`)
    })

    await expect(
      loadOptions({
        client,
        worktreeId: 'repo-1::/remote/worktree'
      })
    ).resolves.toEqual([{ agent: 'claude', label: 'Claude' }])
    expect(client.sendRequest.mock.calls.map(([method]) => method)).toEqual([
      'repo.list',
      'settings.get',
      'preflight.detectRemoteAgents'
    ])
  })

  it('#13752: names another runtime instead of listing the paired host for its workspace', async () => {
    const client = createClient(async (method) => {
      if (method === 'settings.get') {
        return { ok: true, result: { settings: {} } }
      }
      if (method === 'repo.list') {
        return {
          ok: true,
          result: {
            repos: [{ id: 'repo-1', executionHostId: 'runtime:env-b', connectionId: 'b-ssh' }]
          }
        }
      }
      throw new Error(`unexpected request: ${method}`)
    })

    await expect(
      loadOptions({ client, worktreeId: 'repo-1::/srv/worktree' })
    ).rejects.toBeInstanceOf(MobileWorkspaceOnOtherRuntimeError)
    // Neither the paired host nor its SSH targets are probed for a workspace it does not own.
    expect(client.sendRequest.mock.calls.map(([method]) => method)).toEqual([
      'repo.list',
      'settings.get'
    ])
  })

  // Rows on two hosts share the id; the SSH row first, so its connection would name this host's target.
  function sharedRepoIdClient(detectAgents: () => unknown) {
    return createClient(async (method, params) => {
      if (method === 'settings.get') {
        return { ok: true, result: { settings: {} } }
      }
      if (method === 'repo.list') {
        return {
          ok: true,
          result: {
            repos: [
              { id: 'repo-1', executionHostId: 'ssh:a-target', connectionId: 'a-target' },
              { id: 'repo-1', executionHostId: 'runtime:env-b' }
            ]
          }
        }
      }
      if (method === 'preflight.detectAgents') {
        expect(params).toEqual({ worktreeId: 'repo-1::/srv/worktree' })
        return detectAgents()
      }
      throw new Error(`unexpected request: ${method}`)
    })
  }

  it('#13752: lets a refusing host decide a shared repo id, and reads its refusal', async () => {
    const refused = sharedRepoIdClient(() => ({
      ok: false,
      error: { code: 'runtime_error', message: WORKSPACE_ON_OTHER_RUNTIME }
    }))
    await expect(
      loadOptions({
        client: refused,
        worktreeId: 'repo-1::/srv/worktree',
        hostRefusesOtherRuntime: true
      })
    ).rejects.toBeInstanceOf(MobileWorkspaceOnOtherRuntimeError)

    const answered = sharedRepoIdClient(() => ({ ok: true, result: ['claude'] }))
    await expect(
      loadOptions({
        client: answered,
        worktreeId: 'repo-1::/srv/worktree',
        hostRefusesOtherRuntime: true
      })
    ).resolves.toEqual([{ agent: 'claude', label: 'Claude' }])
    expect(answered.sendRequest.mock.calls.map(([method]) => method)).toEqual([
      'repo.list',
      'settings.get',
      'preflight.detectAgents'
    ])
  })

  it('#13752: an older host cannot decide a shared repo id, so nothing is probed', async () => {
    const client = sharedRepoIdClient(() => ({ ok: true, result: ['codex'] }))
    await expect(
      loadOptions({ client, worktreeId: 'repo-1::/srv/worktree' })
    ).rejects.toBeInstanceOf(MobileWorkspaceOnOtherRuntimeError)
    expect(client.sendRequest.mock.calls.map(([method]) => method)).toEqual([
      'repo.list',
      'settings.get'
    ])
  })

  it('refreshes like desktop, and detects only where the host predates refresh for phones', async () => {
    const client = createClient(async (method) => {
      if (method === 'settings.get') {
        return { ok: true, result: { settings: {} } }
      }
      if (method === 'preflight.refreshAgents') {
        return {
          ok: false,
          error: {
            code: 'forbidden',
            message: "Method 'preflight.refreshAgents' is not available to mobile clients"
          }
        }
      }
      if (method === 'preflight.detectAgents') {
        return { ok: true, result: ['claude'] }
      }
      throw new Error(`unexpected request: ${method}`)
    })

    await expect(
      loadOptions({
        client,
        worktreeId: FLOATING_WORKSPACE_WORKTREE_ID,
        refresh: true
      })
    ).resolves.toEqual([{ agent: 'claude', label: 'Claude' }])
    expect(client.sendRequest.mock.calls.map(([method]) => method)).toEqual([
      'preflight.refreshAgents',
      'settings.get',
      'preflight.detectAgents'
    ])
  })
})

describe('mobile new-tab entries', () => {
  it('lists Chat first with the host default engine, then the terminal agents', async () => {
    const client = createClient(async (method) => {
      if (method === 'settings.get') {
        return {
          ok: true,
          result: {
            settings: { defaultTuiAgent: 'claude', newChatEngine: { agent: 'codex', model: 'm-1' } }
          }
        }
      }
      if (method === 'preflight.detectAgents') {
        return { ok: true, result: ['claude', 'codex'] }
      }
      throw new Error(`unexpected request: ${method}`)
    })

    await expect(
      loadEntries({ client, worktreeId: FLOATING_WORKSPACE_WORKTREE_ID })
    ).resolves.toEqual([
      {
        kind: 'chat',
        label: 'Chat',
        engines: ['codex', 'claude'],
        engine: 'codex',
        model: 'm-1'
      },
      { kind: 'agent', agent: 'claude', label: 'Claude' },
      { kind: 'agent', agent: 'codex', label: 'Codex' }
    ])
  })

  it('marks Chat unavailable in a workspace on an SSH host', async () => {
    const client = createClient(async (method) => {
      if (method === 'settings.get') {
        return { ok: true, result: { settings: {} } }
      }
      if (method === 'repo.list') {
        return { ok: true, result: { repos: [{ id: 'repo-1', connectionId: 'ssh-1' }] } }
      }
      if (method === 'preflight.detectRemoteAgents') {
        return { ok: true, result: ['claude'] }
      }
      throw new Error(`unexpected request: ${method}`)
    })

    const options = await loadEntries({
      client,
      worktreeId: 'repo-1::/remote/worktree'
    })

    expect(options[0]).toMatchObject({ kind: 'chat', engine: null, unavailable: 'ssh' })
    expect(options.slice(1)).toMatchObject([{ kind: 'agent', agent: 'claude', label: 'Claude' }])
  })
})

describe('mobile new-tab Chat engines from the host registry', () => {
  const HOST_WITH_REGISTRY = [STRUCTURED_AGENT_SESSION_REGISTERED_AGENTS_RUNTIME_CAPABILITY]

  function registryClient(agents: () => Promise<unknown>, ssh = false) {
    return createClient(async (method) => {
      if (method === 'settings.get') {
        return { ok: true, result: { settings: {} } }
      }
      if (method === 'repo.list') {
        return {
          ok: true,
          result: { repos: [{ id: 'repo-1', ...(ssh ? { connectionId: 'ssh-1' } : {}) }] }
        }
      }
      if (method === 'preflight.detectAgents' || method === 'preflight.detectRemoteAgents') {
        return { ok: true, result: ['claude', 'codex', 'pi'] }
      }
      if (method === 'agentSession.agents') {
        return agents()
      }
      throw new Error(`unexpected request: ${method}`)
    })
  }

  const registered = async () => ({
    ok: true,
    result: {
      agents: ['claude', 'codex', 'pi'].map((agent) => ({ agent, capabilities: {} }))
    }
  })

  it('offers a registered engine beyond Claude and Codex, such as pi', async () => {
    const client = registryClient(registered)

    const options = await loadEntries({
      client,
      worktreeId: 'repo-1::/work/tree',
      hostCapabilities: HOST_WITH_REGISTRY
    })

    expect(options[0]).toMatchObject({ kind: 'chat', engines: ['claude', 'codex', 'pi'] })
    expect(client.sendRequest.mock.calls.map(([method]) => method)).toContain('agentSession.agents')
  })

  it("keeps a plugin agent's name from the list it reads", async () => {
    const agent = 'pi-bolt-p0123456789'
    const client = registryClient(async () => ({
      ok: true,
      result: {
        agents: [
          { agent: 'claude', capabilities: {} },
          { agent, capabilities: {}, displayName: 'Pi-Bolt' }
        ]
      }
    }))

    const options = await loadEntries({
      client,
      worktreeId: 'repo-1::/work/tree',
      hostCapabilities: HOST_WITH_REGISTRY
    })

    expect(options[0]).toMatchObject({
      engines: ['claude', agent],
      pluginAgents: [{ agent, name: 'Pi-Bolt' }]
    })
  })

  it('does not ask a host that does not advertise its registry', async () => {
    const client = registryClient(registered)

    const options = await loadEntries({
      client,
      worktreeId: 'repo-1::/work/tree',
      hostCapabilities: []
    })

    expect(options[0]).toMatchObject({ kind: 'chat', engines: ['claude', 'codex'] })
    expect(client.sendRequest.mock.calls.map(([method]) => method)).not.toContain(
      'agentSession.agents'
    )
  })

  it.each([
    ['refuses', async () => ({ ok: false, error: { code: 'method_not_found', message: 'no' } })],
    ['answers with something that is not a list', async () => ({ ok: true, result: 'nope' })],
    [
      'fails to answer',
      async () => {
        throw new Error('Request timed out')
      }
    ]
  ])('keeps the built-in engines when the host %s', async (_name, agents) => {
    const client = registryClient(agents)

    const options = await loadEntries({
      client,
      worktreeId: 'repo-1::/work/tree',
      hostCapabilities: HOST_WITH_REGISTRY
    })

    expect(options[0]).toMatchObject({ kind: 'chat', engines: ['claude', 'codex'] })
  })

  it('does not read the registry for a workspace on an SSH host', async () => {
    const client = registryClient(registered, true)

    const options = await loadEntries({
      client,
      worktreeId: 'repo-1::/remote/worktree',
      hostCapabilities: HOST_WITH_REGISTRY
    })

    expect(options[0]).toMatchObject({ kind: 'chat', unavailable: 'ssh' })
    expect(client.sendRequest.mock.calls.map(([method]) => method)).not.toContain(
      'agentSession.agents'
    )
  })
})
