// @vitest-environment happy-dom

import { cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RuntimeClientTarget } from '../../../../shared/runtime-client-target'
import { recordHostPluginAgents } from '@/lib/plugin-agent-directory'
import { useStructuredAgentSessionOptions } from './use-structured-agent-session-options'

vi.mock('@/runtime/structured-agent-session-client', () => ({
  callStructuredAgentSession: async (_target: unknown, method: string) =>
    method === 'agentSession.options'
      ? { models: [], current: { permissionMode: 'full-access' } }
      : new Promise(() => {})
}))
vi.mock('@/runtime/structured-agent-session-host-capability', () => ({
  structuredAgentSessionHostKey: () => 'runtime:env-1',
  useStructuredAgentSessionHostCapability: () => false,
  useStructuredAgentSessionHostCapabilityState: () => 'unknown'
}))

const AGENT = 'pi-bolt-p0123456789'
const PAIRED: RuntimeClientTarget = { kind: 'environment', environmentId: 'env-1' }
const mutate = vi.fn(async () => null)

afterEach(cleanup)

describe("a paired chat's permission menu", () => {
  it('offers no Ask for an agent only its host runs on pi-rpc', async () => {
    recordHostPluginAgents('runtime:env-1', [
      {
        agent: AGENT,
        capabilities: {
          rewind: false,
          compact: false,
          contextUsage: false,
          imagePrompts: false,
          steering: 'queue',
          approvalEnforcement: 'quirky'
        },
        driver: 'pi-rpc'
      }
    ])

    const { result } = renderHook(() =>
      useStructuredAgentSessionOptions({
        agent: AGENT,
        sessionId: 'session-1',
        target: PAIRED,
        transportEnabled: true,
        isVisible: true,
        providerVisible: true,
        fence: 1,
        turnId: null,
        unloadedTurnRevisions: undefined,
        mutate
      })
    )

    await waitFor(() =>
      expect(
        result.current.optionSnapshot.find(({ id }) => id === 'permissionMode')?.kind
      ).toMatchObject({ currentValue: 'full-access' })
    )
    expect(
      result.current.optionSnapshot.find(({ id }) => id === 'permissionMode')?.kind
    ).toMatchObject({ choices: [{ value: 'full-access' }] })
  })
})
