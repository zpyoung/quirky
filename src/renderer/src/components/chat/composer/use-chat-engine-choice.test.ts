// @vitest-environment happy-dom

import { cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ switchDraft: vi.fn(), remember: vi.fn() }))

vi.mock('@/store', () => ({
  useAppStore: (select: (state: unknown) => unknown) => select({ settings: {} })
}))
vi.mock('@/lib/agent-detection-target-inventory', () => ({
  readDetectedAgentsForWorktree: () => ['claude']
}))
vi.mock('@/lib/runnable-chat-engines', () => ({ listRunnableChatEngines: () => ['claude'] }))
vi.mock('@/lib/structured-agent-session-draft-launch', () => ({
  switchStructuredDraftEngine: mocks.switchDraft
}))
vi.mock('@/lib/structured-agent-session-launch-label', () => ({
  structuredAgentLabel: (agent: string, host?: string) => `${agent} on ${host}`
}))
vi.mock('@/lib/structured-agent-session-launch-registry', () => ({
  useStructuredAgentSessionLaunchDraft: () => true
}))
vi.mock('@/runtime/use-switchable-harnesses', () => ({
  useHostAgentRoster: () => ({ registered: [] })
}))
vi.mock('./route-shortcuts-storage', function () {
  return { rememberPickerRoute: mocks.remember }
})
vi.mock('./use-host-harness-catalog', () => ({
  useHostHarnessCatalog: () => ({
    harnesses: [],
    hostId: 'local',
    hostLabel: 'This Mac',
    modelsOf: function () {
      return null
    },
    catalogSettled: function () {
      return false
    },
    prepare: () => {},
    pluginAgent: () => undefined
  })
}))

import type { RuntimeClientTarget } from '../../../../../shared/runtime-client-target'
import { useChatEngineChoice } from './use-chat-engine-choice'

const PLUGIN = 'pi-bolt-p0123456789'
const choose = (agent: string, target: RuntimeClientTarget = { kind: 'local' }) =>
  renderHook(() =>
    useChatEngineChoice({
      sessionId: 'session-1',
      agent,
      target,
      worktreeId: 'wt-1',
      isVisible: true
    })
  ).result.current

beforeEach(() => vi.clearAllMocks())
afterEach(cleanup)

describe("an unsent chat whose engine can't run", () => {
  it("keeps a plugin's agent instead of moving the chat to Claude", () => {
    const result = choose(PLUGIN)

    expect(mocks.switchDraft).not.toHaveBeenCalled()
    expect(result.engineChoice.current).toBe(PLUGIN)
    expect(result.noEngine).toBe(false)
  })

  it('still moves a built-in one to a runnable engine', () => {
    choose('codex')

    expect(mocks.switchDraft).toHaveBeenCalledWith(expect.objectContaining({ engine: 'claude' }))
  })
})

describe('browsing and picking an exact model', function () {
  it('exposes the host id and loads choices until the catalog settles', function () {
    const result = choose('claude')

    expect(result.engineChoice.hostId).toBe('local')
    expect(result.engineChoice.choicesFor?.('claude')).toEqual({ state: 'loading' })
  })

  it('seeds the exact model and effort through the draft switch and remembers it', function () {
    mocks.switchDraft.mockReturnValue({ sessionId: 'session-2' })
    const result = choose('claude')

    result.engineChoice.onPick('codex', { model: 'gpt-5', effort: 'high' })

    expect(mocks.switchDraft).toHaveBeenCalledWith(
      expect.objectContaining({
        engine: 'codex',
        options: { model: 'gpt-5', effort: 'high' }
      })
    )
    expect(mocks.remember).toHaveBeenCalledWith('local', {
      agent: 'codex',
      model: 'gpt-5',
      effort: 'high'
    })
  })

  it('does not remember a pick whose draft switch did not happen', function () {
    mocks.switchDraft.mockReturnValue(null)
    const result = choose('claude')

    result.engineChoice.onPick('codex', { model: 'gpt-5', effort: 'high' })

    expect(mocks.remember).not.toHaveBeenCalled()
  })
})

describe('the engine names', () => {
  it("are the chat's own host's", () => {
    const paired = choose(PLUGIN, { kind: 'environment', environmentId: 'env-1' })

    expect(paired.engineChoice.engines.map((engine) => engine.label)).toContain(
      `${PLUGIN} on runtime:env-1`
    )
    expect(choose(PLUGIN).engineChoice.engines.map((engine) => engine.label)).toContain(
      `${PLUGIN} on local`
    )
  })
})
