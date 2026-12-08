// @vitest-environment happy-dom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentMentionTarget } from '../../../../../shared/agent-mention-types'

const mocks = vi.hoisted(() => ({ list: vi.fn() }))

vi.mock('@/runtime/agent-mention-client', () => ({ listAgentMentions: mocks.list }))
vi.mock('@/runtime/structured-agent-session-host-capability', () => ({
  structuredAgentSessionHostKey: () => 'local',
  useStructuredAgentSessionHostCapability: () => true
}))

import {
  resetAgentMentionDirectoriesForTests,
  useAgentMentionDirectory
} from './use-agent-mention-directory'

const LOCAL = { kind: 'local' } as const

function chat(handle: string): AgentMentionTarget {
  return {
    handle,
    kind: 'structured',
    sessionId: 'qs_b',
    liveSessionId: 'qs_b',
    terminalHandle: null,
    agent: 'claude',
    name: null,
    workspaceId: null
  }
}

describe('useAgentMentionDirectory', () => {
  beforeEach(() => {
    mocks.list.mockResolvedValue({ agents: [chat('krill')] })
  })
  afterEach(() => {
    cleanup()
    resetAgentMentionDirectoriesForTests()
    mocks.list.mockReset()
  })

  it('rereads the list when the window regains focus, so a rename made elsewhere shows', async () => {
    const { result } = renderHook(() => useAgentMentionDirectory(LOCAL, 'qs_b'))
    await waitFor(() => expect(result.current.own?.handle).toBe('krill'))

    mocks.list.mockResolvedValue({ agents: [chat('neon')] })
    act(() => {
      window.dispatchEvent(new Event('focus'))
    })

    await waitFor(() => expect(result.current.own?.handle).toBe('neon'))
  })

  it("a refresh after the header's rename reaches the composer reading the same host", async () => {
    const header = renderHook(() => useAgentMentionDirectory(LOCAL, 'qs_b'))
    const composer = renderHook(() => useAgentMentionDirectory(LOCAL, 'qs_b'))
    await waitFor(() => expect(composer.result.current.own?.handle).toBe('krill'))

    mocks.list.mockResolvedValue({ agents: [chat('neon')] })
    await act(async () => {
      await header.result.current.refresh()
    })

    expect(composer.result.current.own?.handle).toBe('neon')
  })

  it('keeps the later answer when an earlier read resolves after it', async () => {
    const { result } = renderHook(() => useAgentMentionDirectory(LOCAL, 'qs_b'))
    await waitFor(() => expect(result.current.own?.handle).toBe('krill'))

    let answerStale: (value: { agents: AgentMentionTarget[] }) => void = () => undefined
    mocks.list.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          answerStale = resolve
        })
    )
    mocks.list.mockResolvedValueOnce({ agents: [chat('neon')] })
    await act(async () => {
      const stale = result.current.refresh()
      await result.current.refresh()
      answerStale({ agents: [chat('krill')] })
      await stale
    })

    expect(result.current.own?.handle).toBe('neon')
  })
})
