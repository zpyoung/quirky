// @vitest-environment happy-dom

import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  WORKSPACE_VIEW_ACTIVITY_FILTERS_RUNTIME_CAPABILITY,
  WORKSPACE_VIEW_SECTIONS_RUNTIME_CAPABILITY,
  WORKTREE_TAGS_RUNTIME_CAPABILITY
} from '../../../../../shared/worktree-runtime-capabilities'
import { normalizeSavedWorkspaceViews } from '../../../../../shared/workspace-view/workspace-view-ui'
import {
  sendUiUpdateToActiveHost,
  useHostSupportsViewActivityFilters,
  useHostSupportsViewSections
} from './ui-update-host-compat'

const mocks = vi.hoisted(() => {
  const nullable = <T>(value: T | null): T | null => value
  const environment = nullable<{ id: string }>({ id: 'env-1' })
  const cached = nullable<boolean>(null)
  return {
    pairedWeb: false,
    environment,
    supported: new Set<string>(),
    failingProbes: new Set<string>(),
    supportedByEnvironment: new Map<string, Set<string>>(),
    probeGates: new Map<string, Promise<void>>(),
    statusListeners: new Set<() => void>(),
    cached
  }
})

vi.mock('@/lib/desktop-window-chrome', () => ({
  isPairedWebClientWindow: () => mocks.pairedWeb
}))

vi.mock('../../../web/preload-api/web-runtime-session', () => ({
  requireActiveEnvironmentOrNull: () => mocks.environment,
  subscribeWebRuntimeStatus: (listener: () => void) => {
    mocks.statusListeners.add(listener)
    return () => mocks.statusListeners.delete(listener)
  }
}))

vi.mock('../../../runtime/runtime-rpc-client', () => ({
  readCachedRuntimeEnvironmentCapability: () => mocks.cached,
  runtimeEnvironmentSupportsCapability: async (environmentId: string, capability: string) => {
    await mocks.probeGates.get(environmentId)
    if (mocks.failingProbes.has(capability)) {
      throw new Error('probe failed')
    }
    return (mocks.supportedByEnvironment.get(environmentId) ?? mocks.supported).has(capability)
  }
}))

type UiUpdate = Parameters<typeof sendUiUpdateToActiveHost>[1]

function savedViewsUpdate(): UiUpdate {
  return { savedWorkspaceViews: normalizeSavedWorkspaceViews([{ id: 'v1', name: 'Mine' }]) }
}

function sentViews(send: ReturnType<typeof vi.fn>): readonly object[] {
  const sent: UiUpdate = send.mock.calls[0][0]
  return sent.savedWorkspaceViews ?? []
}

beforeEach(() => {
  mocks.pairedWeb = false
  mocks.environment = { id: 'env-1' }
  mocks.supported = new Set()
  mocks.failingProbes = new Set()
  mocks.supportedByEnvironment = new Map()
  mocks.probeGates = new Map()
  mocks.statusListeners = new Set()
  mocks.cached = null
})

async function switchActiveEnvironment(environment: { id: string } | null): Promise<void> {
  mocks.environment = environment
  await act(async () => {
    for (const listener of mocks.statusListeners) {
      listener()
    }
  })
}

describe('sendUiUpdateToActiveHost', () => {
  it('sends a desktop window update unchanged and at once', async () => {
    const send = vi.fn().mockResolvedValue(undefined)
    const update = savedViewsUpdate()

    const sending = sendUiUpdateToActiveHost(send, update)

    expect(send).toHaveBeenCalledWith(update)
    await sending
  })

  it('leaves the activity filters on views for a paired host that has the capability', async () => {
    mocks.pairedWeb = true
    mocks.supported = new Set([
      WORKTREE_TAGS_RUNTIME_CAPABILITY,
      WORKSPACE_VIEW_ACTIVITY_FILTERS_RUNTIME_CAPABILITY
    ])
    const send = vi.fn().mockResolvedValue(undefined)

    await sendUiUpdateToActiveHost(send, savedViewsUpdate())

    expect(sentViews(send)[0]).toHaveProperty('activityFilters')
  })

  it('drops the activity filters for a paired host that lacks only that capability', async () => {
    mocks.pairedWeb = true
    mocks.supported = new Set([WORKTREE_TAGS_RUNTIME_CAPABILITY])
    const send = vi.fn().mockResolvedValue(undefined)

    await sendUiUpdateToActiveHost(send, savedViewsUpdate())

    expect(sentViews(send)).toHaveLength(1)
    expect(sentViews(send)[0]).toMatchObject({ id: 'v1', name: 'Mine' })
    expect(sentViews(send)[0]).not.toHaveProperty('activityFilters')
  })

  it('treats a failed capability probe as unsupported for a host never confirmed', async () => {
    mocks.pairedWeb = true
    // a fresh id: confirmed answers are remembered per environment across tests
    mocks.environment = { id: 'env-never-confirmed' }
    mocks.supported = new Set([WORKTREE_TAGS_RUNTIME_CAPABILITY])
    mocks.failingProbes = new Set([WORKSPACE_VIEW_ACTIVITY_FILTERS_RUNTIME_CAPABILITY])
    const send = vi.fn().mockResolvedValue(undefined)

    await sendUiUpdateToActiveHost(send, savedViewsUpdate())

    expect(sentViews(send)[0]).not.toHaveProperty('activityFilters')
  })

  it('keeps the activity filters when a probe fails for a host that confirmed the capability', async () => {
    mocks.pairedWeb = true
    mocks.environment = { id: 'env-confirmed-then-flaky' }
    mocks.supported = new Set([
      WORKTREE_TAGS_RUNTIME_CAPABILITY,
      WORKSPACE_VIEW_ACTIVITY_FILTERS_RUNTIME_CAPABILITY
    ])
    await sendUiUpdateToActiveHost(vi.fn().mockResolvedValue(undefined), savedViewsUpdate())
    mocks.failingProbes = new Set([WORKSPACE_VIEW_ACTIVITY_FILTERS_RUNTIME_CAPABILITY])
    const send = vi.fn().mockResolvedValue(undefined)

    await sendUiUpdateToActiveHost(send, savedViewsUpdate())

    expect(sentViews(send)[0]).toHaveProperty('activityFilters')
  })

  it('re-probes a cached unsupported answer so an upgraded host keeps the activity filters', async () => {
    mocks.pairedWeb = true
    mocks.cached = false
    mocks.supported = new Set([
      WORKTREE_TAGS_RUNTIME_CAPABILITY,
      WORKSPACE_VIEW_ACTIVITY_FILTERS_RUNTIME_CAPABILITY
    ])
    const send = vi.fn().mockResolvedValue(undefined)

    await sendUiUpdateToActiveHost(send, savedViewsUpdate())

    expect(sentViews(send)[0]).toHaveProperty('activityFilters')
  })

  it('leaves the section list out for a paired host that predates it, and sends it to one that has it', async () => {
    mocks.pairedWeb = true
    const update: UiUpdate = {
      sidebarWidth: 280,
      workspaceViewSections: [{ viewId: 'v1', name: 'Mine' }]
    }
    mocks.supported = new Set([WORKTREE_TAGS_RUNTIME_CAPABILITY])
    const send = vi.fn().mockResolvedValue(undefined)

    await sendUiUpdateToActiveHost(send, update)
    mocks.supported.add(WORKSPACE_VIEW_SECTIONS_RUNTIME_CAPABILITY)
    await sendUiUpdateToActiveHost(send, update)

    expect(send.mock.calls).toEqual([[{ sidebarWidth: 280 }], [update]])
  })

  it('sends nothing to a paired host that has neither capability and only saved views to write', async () => {
    mocks.pairedWeb = true
    const send = vi.fn().mockResolvedValue(undefined)

    await sendUiUpdateToActiveHost(send, savedViewsUpdate())

    expect(send).not.toHaveBeenCalled()
  })
})

describe('useHostSupportsViewActivityFilters', () => {
  it('is true for a desktop window', () => {
    mocks.cached = false

    const { result } = renderHook(() => useHostSupportsViewActivityFilters())

    expect(result.current).toBe(true)
  })

  it('is true for a paired client until the host answers, then follows the cached capability', async () => {
    mocks.pairedWeb = true
    mocks.cached = false

    const { result } = renderHook(() => useHostSupportsViewActivityFilters())

    expect(result.current).toBe(true)
    await waitFor(() => expect(result.current).toBe(false))
  })

  it('stays true for a paired client whose host advertises the capability', async () => {
    mocks.pairedWeb = true
    mocks.cached = true

    const { result } = renderHook(() => useHostSupportsViewActivityFilters())

    await waitFor(() => expect(result.current).toBe(true))
  })

  it('probes the host when nothing is cached yet', async () => {
    mocks.pairedWeb = true
    mocks.supported = new Set()

    const { result } = renderHook(() => useHostSupportsViewActivityFilters())

    await waitFor(() => expect(result.current).toBe(false))
  })

  it('turns false when the probe for a never-confirmed environment fails', async () => {
    mocks.pairedWeb = true
    mocks.environment = { id: 'env-hook-never-confirmed' }
    mocks.failingProbes = new Set([WORKSPACE_VIEW_ACTIVITY_FILTERS_RUNTIME_CAPABILITY])

    const { result } = renderHook(() => useHostSupportsViewActivityFilters())

    await waitFor(() => expect(result.current).toBe(false))
  })

  it('stays true for a desktop window even when the capability probe would fail', async () => {
    mocks.failingProbes = new Set([WORKSPACE_VIEW_ACTIVITY_FILTERS_RUNTIME_CAPABILITY])

    const { result } = renderHook(() => useHostSupportsViewActivityFilters())

    await act(async () => {})
    expect(result.current).toBe(true)
  })

  it('re-probes when the active environment changes and shows true while the new probe is pending', async () => {
    mocks.pairedWeb = true
    mocks.supportedByEnvironment.set('env-1', new Set())
    mocks.supportedByEnvironment.set(
      'env-2',
      new Set([WORKSPACE_VIEW_ACTIVITY_FILTERS_RUNTIME_CAPABILITY])
    )
    let releaseProbe: () => void = () => {}
    const { result } = renderHook(() => useHostSupportsViewActivityFilters())
    await waitFor(() => expect(result.current).toBe(false))
    mocks.probeGates.set(
      'env-2',
      new Promise<void>((resolve) => {
        releaseProbe = resolve
      })
    )

    await switchActiveEnvironment({ id: 'env-2' })

    expect(result.current).toBe(true)
    await act(async () => releaseProbe())
    expect(result.current).toBe(true)
  })

  it('turns false when the active environment changes to a host without the capability', async () => {
    mocks.pairedWeb = true
    mocks.supportedByEnvironment.set(
      'env-1',
      new Set([WORKSPACE_VIEW_ACTIVITY_FILTERS_RUNTIME_CAPABILITY])
    )
    mocks.supportedByEnvironment.set('env-2', new Set())
    const { result } = renderHook(() => useHostSupportsViewActivityFilters())
    await waitFor(() => expect(mocks.statusListeners.size).toBe(1))
    await act(async () => {})
    expect(result.current).toBe(true)

    await switchActiveEnvironment({ id: 'env-2' })

    await waitFor(() => expect(result.current).toBe(false))
  })

  it('probes an environment paired after the hook mounted', async () => {
    mocks.pairedWeb = true
    mocks.environment = null
    const { result } = renderHook(() => useHostSupportsViewActivityFilters())
    await waitFor(() => expect(mocks.statusListeners.size).toBe(1))
    expect(result.current).toBe(true)

    await switchActiveEnvironment({ id: 'env-1' })

    await waitFor(() => expect(result.current).toBe(false))
  })

  it('stops listening for environment changes on unmount', async () => {
    mocks.pairedWeb = true
    const { unmount } = renderHook(() => useHostSupportsViewActivityFilters())
    await waitFor(() => expect(mocks.statusListeners.size).toBe(1))

    unmount()

    expect(mocks.statusListeners.size).toBe(0)
  })
})

describe('useHostSupportsViewSections', () => {
  it('answers for its own capability, not the activity filters one', async () => {
    mocks.pairedWeb = true
    mocks.supported = new Set([WORKSPACE_VIEW_ACTIVITY_FILTERS_RUNTIME_CAPABILITY])

    const { result } = renderHook(() => useHostSupportsViewSections())

    await waitFor(() => expect(result.current).toBe(false))
  })
})
