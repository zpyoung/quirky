// @vitest-environment happy-dom

import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RuntimeClientTarget } from '../../../../../shared/runtime-client-target'
import { resetHostModelCatalogSnapshotsForTests } from '@/runtime/host-model-catalog-snapshots'
import { useAppStore } from '@/store'
import { recordHostPluginAgents } from '@/lib/plugin-agent-directory'
import { useComposerHarnessSwitch } from './use-composer-harness-switch'

const mocks = vi.hoisted(() => ({ call: vi.fn(), roster: ['claude', 'codex'] }))

vi.mock('@/runtime/structured-agent-session-client', () => ({
  callStructuredAgentSession: mocks.call
}))
vi.mock('@/runtime/structured-agent-session-host-capability', () => ({
  structuredAgentSessionHostKey: () => 'local',
  useStructuredAgentSessionHostCapability: () => true
}))
vi.mock('@/runtime/use-switchable-harnesses', () => ({
  useSwitchableHarnesses: () =>
    mocks.roster.map((agent) => ({
      agent,
      state: 'available' as const,
      reason: null,
      capabilities: null
    }))
}))

const TARGET: RuntimeClientTarget = { kind: 'local' }
const LISTED = {
  origin: 'probe',
  models: [{ id: 'gpt-5', label: 'GPT 5', isDefault: true, efforts: [] }]
}

function mountHook() {
  return renderHook(() =>
    useComposerHarnessSwitch({
      controller: {
        isWorking: false,
        backgroundTasks: { show: false, tasks: [] },
        prompts: [],
        journalItems: [],
        optionSurface: { getSnapshot: () => [] }
      } as never,
      sessionId: 's1',
      agent: 'claude',
      target: TARGET,
      isVisible: true
    })
  )
}

describe('useComposerHarnessSwitch model catalogs', () => {
  beforeEach(() => {
    resetHostModelCatalogSnapshotsForTests()
    mocks.call.mockReset()
  })
  afterEach(cleanup)

  it('shows the models once a listing the host reported in progress lands', async () => {
    mocks.call.mockImplementation(async (_target, _method, params) =>
      params.waitForListing ? LISTED : { origin: 'unknown', models: [], listingInProgress: true }
    )
    const { result } = mountHook()

    expect(result.current.harness?.choicesFor('codex')).toEqual({ state: 'loading' })
    act(() => result.current.harness?.prepare('codex'))

    await waitFor(() => {
      expect(result.current.harness?.choicesFor('codex')).toEqual({
        state: 'ready',
        choices: [expect.objectContaining({ id: 'gpt-5', label: 'GPT 5' })]
      })
    })
    expect(mocks.call.mock.calls.map((call) => call[2])).toEqual([
      { agent: 'codex' },
      { agent: 'codex', waitForListing: true }
    ])
  })

  it('settles on the default model when the host has no list and none is coming', async () => {
    mocks.call.mockResolvedValue({ origin: 'unknown', models: [] })
    const { result } = mountHook()

    act(() => result.current.harness?.prepare('codex'))

    await waitFor(() => {
      expect(result.current.harness?.choicesFor('codex')).toEqual({
        state: 'ready',
        choices: [expect.objectContaining({ id: 'default' })]
      })
    })
    expect(mocks.call).toHaveBeenCalledTimes(1)
  })
})

describe('useComposerHarnessSwitch failure copy', () => {
  beforeEach(() => {
    resetHostModelCatalogSnapshotsForTests()
    mocks.call.mockReset()
  })
  afterEach(cleanup)

  function answerSwitch(reply: () => Promise<unknown>): void {
    mocks.call.mockImplementation(async (_target, method) =>
      method === 'agentSession.history' ? { ok: true, page: { fence: 1 } } : reply()
    )
  }

  it('says the outcome could not be confirmed, not that the chat stayed, when the reply is lost', async () => {
    answerSwitch(async () => {
      throw new Error('timed out')
    })
    const { result } = mountHook()

    act(() => result.current.harness?.switchTo('codex'))

    await waitFor(() => {
      expect(result.current.failure?.text).toBe(
        "Couldn't confirm the switch. Check the chat's engine."
      )
    })
    expect(result.current.failure?.text).not.toContain('stays')
  })

  it('keeps the host refusal copy, including that the chat stays', async () => {
    answerSwitch(async () => ({
      ok: true,
      replayed: false,
      fence: 1,
      value: { status: 'refused', reason: 'not-signed-in' }
    }))
    const { result } = mountHook()

    act(() => result.current.harness?.switchTo('codex'))

    await waitFor(() => {
      expect(result.current.failure?.text).toBe(
        "Couldn't start Codex: not signed in on this host. The chat stays on Claude."
      )
    })
  })
})

describe('useComposerHarnessSwitch Chat engines setting', () => {
  const initialSettings = useAppStore.getState().settings
  afterEach(() => {
    cleanup()
    mocks.roster = ['claude', 'codex']
    useAppStore.setState({ settings: initialSettings })
  })

  it('leaves out an engine switched off in Chat engines but keeps the chat on its own', () => {
    mocks.roster = ['claude', 'codex', 'pi']
    useAppStore.setState({
      settings: { nativeChatProviders: { claude: false, codex: false } }
    } as never)
    const { result } = mountHook()

    expect(result.current.harness?.harnesses.map((row) => row.agent)).toEqual(['claude', 'pi'])
  })
})

describe('useComposerHarnessSwitch on a paired host', () => {
  const PLUGIN = 'pi-bolt-p0123456789'
  const row = (displayName: string, driver: 'acp' | 'pi-rpc') => ({
    agent: PLUGIN,
    capabilities: {
      rewind: false,
      compact: false,
      contextUsage: false,
      imagePrompts: false,
      steering: 'queue' as const,
      approvalEnforcement: 'quirky' as const
    },
    displayName,
    driver
  })

  afterEach(() => {
    cleanup()
    mocks.roster = ['claude', 'codex']
  })

  it("names the agent and lands the permission as that host's driver has it", () => {
    recordHostPluginAgents('local', [row('Pi Here', 'acp')])
    recordHostPluginAgents('runtime:env-1', [row('Pi There', 'pi-rpc')])
    mocks.roster = ['claude', PLUGIN]
    const permission = {
      id: 'permissionMode',
      kind: { type: 'select', currentValue: 'ask', choices: [] }
    }
    const { result } = renderHook(() =>
      useComposerHarnessSwitch({
        controller: {
          isWorking: false,
          backgroundTasks: { show: false, tasks: [] },
          prompts: [],
          journalItems: [],
          optionSurface: { getSnapshot: () => [permission] }
        } as never,
        sessionId: 's1',
        agent: 'claude',
        target: { kind: 'environment', environmentId: 'env-1' },
        isVisible: false
      })
    )

    expect(result.current.harness?.harnesses.map((entry) => entry.label)).toContain('Pi There')
    const footer = result.current.harness?.footerFor(PLUGIN)
    expect(footer).toContain('Pi There gets the handoff')
    expect(footer).toContain("you'll be in full access")
  })
})
