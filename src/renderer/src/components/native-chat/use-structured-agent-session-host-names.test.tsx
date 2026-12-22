// @vitest-environment happy-dom

import { cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type * as StructuredClient from '@/runtime/structured-agent-session-client'
import {
  recordHostPluginAgents,
  resetPluginAgentDirectoryForTests
} from '@/lib/plugin-agent-directory'
import type { AgentSessionRegisteredAgent } from '../../../../shared/agent-session-registered-agents'
import type { RuntimeClientTarget } from '../../../../shared/runtime-client-target'
import { resetStructuredAgentSessionReadOwnersForTests } from './structured-agent-session-read-owner'
import {
  fakeHost,
  journalRow,
  userRow
} from './use-structured-agent-session-fake-host.test-support'
import { useStructuredAgentSession } from './use-structured-agent-session'

vi.mock('@/runtime/structured-agent-session-client', async (importOriginal) => {
  const actual = await importOriginal<typeof StructuredClient>()
  const fake = await import('./use-structured-agent-session-fake-host.test-support')
  return { ...actual, ...fake.fakeStructuredSessionClient() }
})

const AGENT = 'pi-bolt-p0123456789'

function listAs(executionHostId: string, displayName: string): void {
  recordHostPluginAgents(executionHostId, [
    // SAFETY: the directory reads the agent and its name.
    { agent: AGENT, displayName } as AgentSessionRegisteredAgent
  ])
}

describe('useStructuredAgentSession agent names', () => {
  afterEach(() => {
    cleanup()
    resetStructuredAgentSessionReadOwnersForTests()
    resetPluginAgentDirectoryForTests()
    localStorage.clear()
  })

  it.each<[RuntimeClientTarget, string]>([
    [{ kind: 'local' }, 'Bolt Here'],
    [{ kind: 'environment', environmentId: 'far' }, 'Bolt There']
  ])('names the agent as the chat’s own host does (%o)', async (target, name) => {
    listAs('local', 'Bolt Here')
    listAs('runtime:far', 'Bolt There')
    fakeHost.start({
      items: [
        userRow('u1', 1, 'go'),
        journalRow('turn-1', 2, { kind: 'turn', turnId: 't', state: 'interrupted' })
      ]
    })
    const { result } = renderHook(() =>
      useStructuredAgentSession({
        sessionId: `session-${target.kind}`,
        agent: AGENT,
        target,
        isVisible: true
      })
    )

    await waitFor(() => expect(result.current.journalItems.length).toBeGreaterThan(2))
    expect(JSON.stringify(result.current.journalItems)).toContain(name)
  })
})
