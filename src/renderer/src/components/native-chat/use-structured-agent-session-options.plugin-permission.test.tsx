// @vitest-environment happy-dom

import { cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { STRUCTURED_AGENT_SESSION_REGISTERED_AGENTS_RUNTIME_CAPABILITY } from '../../../../shared/protocol-version'
import type { SessionOptionDescriptor } from '../../../../shared/native-chat-session-options'

const mocks = vi.hoisted(() => ({ call: vi.fn(), roster: vi.fn(), hostMode: 'full-access' }))

vi.mock('sonner', () => ({ toast: { error: vi.fn() } }))
vi.mock('@/runtime/runtime-rpc-client', () => ({ callRuntimeRpc: mocks.roster }))
vi.mock('@/runtime/structured-agent-session-client', () => ({
  callStructuredAgentSession: mocks.call
}))
vi.mock('./native-chat-session-option-settings-write', () => ({
  enqueueSessionOptionSettingsWrite: vi.fn()
}))
vi.mock('@/lib/structured-agent-session-launch-options', () => ({
  holdStructuredAgentSessionLaunchOption: vi.fn(),
  getStructuredAgentSessionLaunchSelection: () => null
}))

const AGENT = 'pi-bolt-p0123456789'
const ROW = {
  agent: AGENT,
  capabilities: {},
  displayName: 'Pi-Bolt',
  driver: 'pi-rpc',
  fullAccessOnly: true
}
const ASKING = { nativeChatPermissionMode: 'ask' } as const

/** Fresh modules, as a reloaded window has, with what the last one stored. */
async function loadWindow() {
  vi.resetModules()
  const [agents, defaults, options] = await Promise.all([
    import('@/runtime/host-structured-agents'),
    import('../../../../shared/native-chat-session-option-defaults'),
    import('./use-structured-agent-session-options')
  ])
  return { ...agents, ...defaults, ...options }
}

type Window = Awaited<ReturnType<typeof loadWindow>>

const readRoster = (window: Window) =>
  window.loadHostStructuredAgents(
    'local',
    [STRUCTURED_AGENT_SESSION_REGISTERED_AGENTS_RUNTIME_CAPABILITY],
    null
  )

function renderChat(window: Window, initialAgent: string, draft: boolean) {
  const mutate = vi.fn(async () => null)
  return renderHook(
    ({ agent }) =>
      window.useStructuredAgentSessionOptions({
        agent,
        sessionId: 'session-1',
        target: { kind: 'local' },
        transportEnabled: !draft,
        isVisible: true,
        providerVisible: !draft,
        fence: draft ? null : 1,
        turnId: null,
        unloadedTurnRevisions: undefined,
        mutate,
        ...(draft
          ? {
              launch: {
                kind: 'new' as const,
                seedOptions: window.structuredLaunchSeedOptions(ASKING, agent),
                heldOptions: {}
              }
            }
          : {})
      }),
    { initialProps: { agent: initialAgent } }
  )
}

function permission(snapshot: readonly SessionOptionDescriptor[]) {
  const entry = snapshot.find((descriptor) => descriptor.id === 'permissionMode')
  return entry?.kind.type === 'select'
    ? { shown: entry.kind.currentValue, offered: entry.kind.choices.map(({ value }) => value) }
    : null
}

const FULL_ACCESS_ONLY = { shown: 'full-access', offered: ['full-access'] }

beforeEach(() => {
  localStorage.clear()
  mocks.roster.mockReset().mockResolvedValue({ agents: [ROW] })
  mocks.call
    .mockReset()
    .mockImplementation((_target: unknown, method: string) =>
      method === 'agentSession.options'
        ? Promise.resolve({ models: [], current: { permissionMode: mocks.hostMode } })
        : new Promise(() => {})
    )
})
afterEach(cleanup)

describe("the permission mode of a plugin agent's chat on the pi-rpc driver", () => {
  it('is Full access for a new chat, even where new chats ask', async () => {
    const window = await loadWindow()
    await readRoster(window)

    const { result } = renderChat(window, AGENT, true)

    expect(permission(result.current.optionSnapshot)).toEqual(FULL_ACCESS_ONLY)
  })

  it('stays so after a reload, before the host has listed its agents', async () => {
    await readRoster(await loadWindow())
    const reloaded = await loadWindow()

    const { result } = renderChat(reloaded, AGENT, true)

    expect(mocks.roster).toHaveBeenCalledTimes(1)
    expect(permission(result.current.optionSnapshot)).toEqual(FULL_ACCESS_ONLY)
  })

  it('offers no Ask when a chat switches to it', async () => {
    const window = await loadWindow()
    await readRoster(window)
    mocks.hostMode = 'ask'
    const { result, rerender } = renderChat(window, 'claude', false)
    await waitFor(() => expect(permission(result.current.optionSnapshot)?.shown).toBe('ask'))

    mocks.hostMode = 'full-access'
    rerender({ agent: AGENT })

    await waitFor(() => expect(permission(result.current.optionSnapshot)).toEqual(FULL_ACCESS_ONLY))
  })
})
