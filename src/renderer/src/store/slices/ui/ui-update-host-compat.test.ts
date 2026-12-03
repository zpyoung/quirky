// @vitest-environment happy-dom

import { renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  WORKSPACE_VIEW_ACTIVITY_FILTERS_RUNTIME_CAPABILITY,
  WORKTREE_TAGS_RUNTIME_CAPABILITY
} from '../../../../../shared/worktree-runtime-capabilities'
import { normalizeSavedWorkspaceViews } from '../../../../../shared/workspace-view/workspace-view-ui'
import {
  sendUiUpdateToActiveHost,
  useHostSupportsViewActivityFilters
} from './ui-update-host-compat'

const mocks = vi.hoisted(() => ({
  pairedWeb: false,
  environment: { id: 'env-1' } as { id: string } | null,
  supported: new Set<string>(),
  failingProbes: new Set<string>(),
  cached: null as boolean | null
}))

vi.mock('@/lib/desktop-window-chrome', () => ({
  isPairedWebClientWindow: () => mocks.pairedWeb
}))

vi.mock('../../../web/preload-api/web-runtime-session', () => ({
  requireActiveEnvironmentOrNull: () => mocks.environment
}))

vi.mock('../../../runtime/runtime-rpc-client', () => ({
  readCachedRuntimeEnvironmentCapability: () => mocks.cached,
  runtimeEnvironmentSupportsCapability: (_environmentId: string, capability: string) =>
    mocks.failingProbes.has(capability)
      ? Promise.reject(new Error('probe failed'))
      : Promise.resolve(mocks.supported.has(capability))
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
  mocks.cached = null
})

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

  it('treats a failed capability probe as unsupported', async () => {
    mocks.pairedWeb = true
    mocks.supported = new Set([WORKTREE_TAGS_RUNTIME_CAPABILITY])
    mocks.failingProbes = new Set([WORKSPACE_VIEW_ACTIVITY_FILTERS_RUNTIME_CAPABILITY])
    const send = vi.fn().mockResolvedValue(undefined)

    await sendUiUpdateToActiveHost(send, savedViewsUpdate())

    expect(sentViews(send)[0]).not.toHaveProperty('activityFilters')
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

  it('stays true when the probe fails', async () => {
    mocks.pairedWeb = true
    mocks.failingProbes = new Set([WORKSPACE_VIEW_ACTIVITY_FILTERS_RUNTIME_CAPABILITY])

    const { result } = renderHook(() => useHostSupportsViewActivityFilters())

    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(result.current).toBe(true)
  })
})
