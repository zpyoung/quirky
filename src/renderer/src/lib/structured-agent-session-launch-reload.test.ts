// @vitest-environment happy-dom

import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { RuntimeMobileSessionTabsResult } from '../../../shared/runtime-session-contracts'
import {
  StructuredAgentSessionCreateRefusalError,
  type StructuredAgentSessionLaunchIntent
} from '@/lib/launch-structured-agent-session'
import type * as RecoveryModule from '@/lib/structured-agent-session-launch-recovery'

const mocks = vi.hoisted(() => ({
  abandonIntent: vi.fn(),
  callStructuredAgentSession: vi.fn(),
  launch: vi.fn(),
  restoreIntent: vi.fn(),
  retryIntent: vi.fn(),
  seedDraft: vi.fn(),
  clearDraft: vi.fn(),
  refresh: vi.fn()
}))

vi.mock('@/lib/launch-structured-agent-session', () => {
  class StructuredAgentSessionCreateRefusalError extends Error {}
  return {
    abandonStructuredAgentSessionLaunchIntent: mocks.abandonIntent,
    createStructuredAgentSessionLaunchIntent: vi.fn(),
    launchStructuredAgentSession: mocks.launch,
    restoreStructuredAgentSessionLaunchIntent: mocks.restoreIntent,
    retryStructuredAgentSessionLaunchIntent: mocks.retryIntent,
    StructuredAgentSessionCreateRefusalError
  }
})

vi.mock('@/lib/structured-agent-session-launch-recovery', async () => {
  const actual = await vi.importActual<typeof RecoveryModule>(
    '@/lib/structured-agent-session-launch-recovery'
  )
  return { ...actual, launchAndReconcile: vi.fn(actual.launchAndReconcile) }
})

vi.mock('@/runtime/local-structured-session-tabs-sync/inventory-refresh', () => ({
  refreshLocalStructuredSessionTabs: mocks.refresh
}))

vi.mock('@/runtime/structured-agent-session-client', () => ({
  callStructuredAgentSession: mocks.callStructuredAgentSession
}))

vi.mock('@/store', () => ({
  useAppStore: {
    getState: () => ({
      seedNativeChatLaunchDraft: mocks.seedDraft,
      clearNativeChatLaunchDraft: mocks.clearDraft
    })
  }
}))

vi.mock('@/i18n/i18n', () => ({
  translate: (_key: string, fallback: string) => fallback
}))

vi.mock('@/lib/agent-catalog', () => ({
  getAgentLabel: (agent: string) => (agent === 'codex' ? 'Codex' : 'Claude')
}))

import {
  cancelStructuredAgentLaunch,
  restoreStructuredDraftLaunch,
  retryStructuredAgentSessionLaunch
} from './structured-agent-session-launch'
import { resetStructuredAgentLaunchPersistenceForTests } from './structured-agent-session-launch-persistence'
import { holdStructuredAgentSessionLaunchOption } from './structured-agent-session-launch-options'
import {
  getStructuredAgentSessionLaunchLifecycle,
  isStructuredAgentSessionLaunchDraft,
  releaseStructuredLaunchCreateGate,
  resetStructuredAgentLaunchRegistryForTests
} from './structured-agent-session-launch-registry'

function launchIntent(worktreeId: string, sessionId: string): StructuredAgentSessionLaunchIntent {
  return {
    worktreeId,
    executionHostId: 'local',
    target: { kind: 'local' },
    sessionId,
    agent: 'codex',
    params: {
      envelope: {
        sessionId,
        clientOperationId: 'operation-reloaded',
        expectedRuntimeFence: null,
        payloadFingerprint: 'fingerprint-reloaded'
      },
      worktree: `id:${worktreeId}`,
      agent: 'codex'
    }
  }
}

function publishedSnapshot(worktreeId: string, sessionId: string): RuntimeMobileSessionTabsResult {
  return {
    worktree: worktreeId,
    publicationEpoch: 'epoch-1',
    snapshotVersion: 1,
    activeGroupId: null,
    activeTabId: null,
    activeTabType: null,
    tabs: [
      {
        type: 'agent-session',
        id: 'tab-1',
        title: 'Codex',
        sessionId,
        agent: 'codex',
        isActive: true
      }
    ]
  }
}

async function flushLaunchSettlement(): Promise<void> {
  for (let index = 0; index < 20; index += 1) {
    await Promise.resolve()
  }
}

describe('structured agent launch reload recovery', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
    resetStructuredAgentLaunchPersistenceForTests()
    resetStructuredAgentLaunchRegistryForTests()
    mocks.callStructuredAgentSession.mockResolvedValue({ ok: true, page: { fence: 4 } })
    mocks.restoreIntent.mockImplementation(
      (args: {
        worktreeId: string
        sessionId: string
        agent: 'claude' | 'codex'
        clientOperationId: string
        payloadFingerprint: string
        expectedRuntimeFence: number | null
      }) => ({
        ...launchIntent(args.worktreeId, args.sessionId),
        agent: args.agent,
        params: {
          ...launchIntent(args.worktreeId, args.sessionId).params,
          agent: args.agent,
          envelope: {
            sessionId: args.sessionId,
            clientOperationId: args.clientOperationId,
            payloadFingerprint: args.payloadFingerprint,
            expectedRuntimeFence: args.expectedRuntimeFence
          }
        }
      })
    )
  })

  it('retries a reload-interrupted launch with the persisted operation identity', async () => {
    const worktreeId = 'wt-reload'
    const sessionId = 'codex-reload-session'
    localStorage.setItem(
      'quirky:structuredAgentLaunches:v1',
      JSON.stringify([
        {
          sessionId,
          agent: 'codex',
          lifecycle: 'pending',
          clientOperationId: 'operation-reloaded',
          payloadFingerprint: 'fingerprint-reloaded',
          expectedRuntimeFence: null
        }
      ])
    )
    mocks.launch.mockResolvedValueOnce({ sessionId, fence: 4 })
    mocks.refresh
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([publishedSnapshot(worktreeId, sessionId)])

    expect(retryStructuredAgentSessionLaunch(worktreeId, sessionId)).toBe(true)
    await flushLaunchSettlement()

    expect(mocks.launch).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId,
        worktreeId,
        params: expect.objectContaining({
          envelope: expect.objectContaining({
            clientOperationId: 'operation-reloaded',
            payloadFingerprint: 'fingerprint-reloaded'
          })
        })
      }),
      expect.any(Function),
      true,
      expect.any(Function)
    )
  })

  // Nothing was sent for a draft, so a reload has no unknown outcome: it comes back unsent.
  it('restores a draft after a reload as a draft whose create is still held', () => {
    const sessionId = 'codex-draft-session'
    localStorage.setItem(
      'quirky:structuredAgentLaunches:v1',
      JSON.stringify([
        {
          sessionId,
          agent: 'codex',
          lifecycle: 'pending',
          draft: true,
          clientOperationId: 'operation-reloaded',
          payloadFingerprint: 'fingerprint-reloaded',
          expectedRuntimeFence: null
        }
      ])
    )
    const gate = {
      promise: new Promise<'release' | 'cancel'>(() => {}),
      release: vi.fn(),
      cancel: vi.fn()
    }
    mocks.restoreIntent.mockReturnValueOnce({
      ...launchIntent('wt-draft', sessionId),
      createGate: gate
    })
    mocks.launch.mockReturnValue(new Promise(() => {}))
    resetStructuredAgentLaunchPersistenceForTests()

    expect(isStructuredAgentSessionLaunchDraft(sessionId)).toBe(true)
    expect(getStructuredAgentSessionLaunchLifecycle('wt-draft', sessionId)).toBe('pending')

    const restored = restoreStructuredDraftLaunch('wt-draft', sessionId)

    expect(mocks.restoreIntent).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId, worktreeId: 'wt-draft', draft: true })
    )
    expect(restored?.intent.createGate).toBe(gate)
    expect(releaseStructuredLaunchCreateGate(sessionId)).toBe(true)
    expect(gate.release).toHaveBeenCalledOnce()
    expect(isStructuredAgentSessionLaunchDraft(sessionId)).toBe(false)
    expect(releaseStructuredLaunchCreateGate(sessionId)).toBe(false)
    expect(restoreStructuredDraftLaunch('wt-draft', sessionId)).toBeUndefined()
  })

  it('keeps the picks made on an unsent draft across a reload', () => {
    const sessionId = 'codex-picked-draft'
    localStorage.setItem(
      'quirky:structuredAgentLaunches:v1',
      JSON.stringify([
        {
          sessionId,
          agent: 'codex',
          lifecycle: 'pending',
          draft: true,
          clientOperationId: 'operation-reloaded',
          payloadFingerprint: 'fingerprint-reloaded',
          expectedRuntimeFence: null
        }
      ])
    )
    const gatedIntent = (): StructuredAgentSessionLaunchIntent => ({
      ...launchIntent('wt-draft', sessionId),
      createGate: {
        promise: new Promise<'release' | 'cancel'>(() => {}),
        release: vi.fn(),
        cancel: vi.fn()
      }
    })
    mocks.restoreIntent.mockReturnValueOnce(gatedIntent()).mockReturnValueOnce(gatedIntent())
    mocks.launch.mockReturnValue(new Promise(() => {}))
    resetStructuredAgentLaunchPersistenceForTests()
    restoreStructuredDraftLaunch('wt-draft', sessionId)
    void holdStructuredAgentSessionLaunchOption(sessionId, 'model', 'gpt-5.6-sol')
    void holdStructuredAgentSessionLaunchOption(sessionId, 'effort', 'high')

    resetStructuredAgentLaunchRegistryForTests()
    resetStructuredAgentLaunchPersistenceForTests()
    const restored = restoreStructuredDraftLaunch('wt-draft', sessionId)

    expect(restored?.selection.held).toEqual({ model: 'gpt-5.6-sol', effort: 'high' })
  })

  it('keeps a draft unsent when a failed pre-create check is retried', async () => {
    const sessionId = 'codex-failed-draft'
    localStorage.setItem(
      'quirky:structuredAgentLaunches:v1',
      JSON.stringify([
        {
          sessionId,
          agent: 'codex',
          lifecycle: 'pending',
          draft: true,
          clientOperationId: 'operation-reloaded',
          payloadFingerprint: 'fingerprint-reloaded',
          expectedRuntimeFence: null
        }
      ])
    )
    const gate = {
      promise: new Promise<'release' | 'cancel'>(() => {}),
      release: vi.fn(),
      cancel: vi.fn()
    }
    mocks.restoreIntent.mockReturnValueOnce({
      ...launchIntent('wt-draft', sessionId),
      createGate: gate
    })
    mocks.retryIntent.mockImplementation(
      ({ createGate: _gate, ...rebuilt }: StructuredAgentSessionLaunchIntent) => rebuilt
    )
    mocks.launch
      .mockRejectedValueOnce(new StructuredAgentSessionCreateRefusalError('unsupported'))
      .mockReturnValue(new Promise(() => {}))
    resetStructuredAgentLaunchPersistenceForTests()
    restoreStructuredDraftLaunch('wt-draft', sessionId)
    await flushLaunchSettlement()
    expect(getStructuredAgentSessionLaunchLifecycle('wt-draft', sessionId)).toBe('failed')

    expect(retryStructuredAgentSessionLaunch('wt-draft', sessionId)).toBe(true)

    expect(mocks.launch.mock.calls[1]?.[0].createGate).toBe(gate)
    expect(isStructuredAgentSessionLaunchDraft(sessionId)).toBe(true)
  })

  it("abandons a draft's held create when its chat is closed", () => {
    const sessionId = 'codex-closed-draft'
    localStorage.setItem(
      'quirky:structuredAgentLaunches:v1',
      JSON.stringify([
        {
          sessionId,
          agent: 'codex',
          lifecycle: 'pending',
          draft: true,
          clientOperationId: 'operation-reloaded',
          payloadFingerprint: 'fingerprint-reloaded',
          expectedRuntimeFence: null
        }
      ])
    )
    const gate = {
      promise: new Promise<'release' | 'cancel'>(() => {}),
      release: vi.fn(),
      cancel: vi.fn()
    }
    mocks.restoreIntent.mockReturnValueOnce({
      ...launchIntent('wt-draft', sessionId),
      createGate: gate
    })
    mocks.launch.mockReturnValue(new Promise(() => {}))
    resetStructuredAgentLaunchPersistenceForTests()
    restoreStructuredDraftLaunch('wt-draft', sessionId)

    expect(cancelStructuredAgentLaunch('wt-draft', sessionId)).toBe(true)

    expect(gate.cancel).toHaveBeenCalledOnce()
    expect(gate.release).not.toHaveBeenCalled()
    expect(restoreStructuredDraftLaunch('wt-draft', sessionId)).toBeUndefined()
  })

  it('does not restore a session that was never a draft', () => {
    const sessionId = 'codex-sent-session'
    localStorage.setItem(
      'quirky:structuredAgentLaunches:v1',
      JSON.stringify([
        {
          sessionId,
          agent: 'codex',
          lifecycle: 'visibility-unknown',
          clientOperationId: 'operation-reloaded',
          payloadFingerprint: 'fingerprint-reloaded',
          expectedRuntimeFence: null
        }
      ])
    )
    resetStructuredAgentLaunchPersistenceForTests()

    expect(restoreStructuredDraftLaunch('wt-draft', sessionId)).toBeUndefined()
    expect(isStructuredAgentSessionLaunchDraft(sessionId)).toBe(false)
  })
})
