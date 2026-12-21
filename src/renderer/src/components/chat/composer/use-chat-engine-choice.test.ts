// @vitest-environment happy-dom

import { cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ switchDraft: vi.fn() }))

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
  structuredAgentLabel: (agent: string) => agent
}))
vi.mock('@/lib/structured-agent-session-launch-registry', () => ({
  useStructuredAgentSessionLaunchDraft: () => true
}))
vi.mock('@/runtime/use-switchable-harnesses', () => ({
  useHostAgentRoster: () => ({ registered: [] })
}))
vi.mock('./use-host-harness-catalog', () => ({
  useHostHarnessCatalog: () => ({
    harnesses: [],
    hostLabel: 'This Mac',
    prepare: () => {},
    pluginAgent: () => undefined
  })
}))

import { useChatEngineChoice } from './use-chat-engine-choice'

const PLUGIN = 'pi-bolt-p0123456789'
const choose = (agent: string) =>
  renderHook(() =>
    useChatEngineChoice({
      sessionId: 'session-1',
      agent,
      target: { kind: 'local' },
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
