// @vitest-environment happy-dom
import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RuntimeEnvironmentStatus } from '../../../../shared/runtime-host-status'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/runtime-compatibility-test-fixture'

const mocks = vi.hoisted(() => {
  const state = {
    runtimeStatusByEnvironmentId: new Map<string, RuntimeEnvironmentStatus>(),
    runtimeEnvironments: [{ id: 'env-a', name: 'Studio PC' }],
    remoteBrowserPageHandlesByPageId: {}
  }
  const useAppStore = <T,>(selector: (s: typeof state) => T): T => selector(state)
  useAppStore.getState = () => state
  return { state, useAppStore, ensure: vi.fn(), ownHostClientId: 'desktop-self' }
})

vi.mock('@/store', () => ({ useAppStore: mocks.useAppStore }))
vi.mock('@/runtime/restored-client-hosted-browser-host-attach', () => ({
  ensureBrowserClientHostOnRuntimeContact: mocks.ensure
}))
vi.mock('@/runtime/browser-client-host-identity', () => ({
  readBrowserClientHostId: () => mocks.ownHostClientId
}))
vi.mock('./browser-reopen-on-server', () => ({ reopenBrowserPageOnServer: vi.fn() }))
vi.mock('sonner', () => ({ toast: { error: vi.fn() } }))

import { ClientHostedBrowserUnavailableNotice } from './client-hosted-browser-unavailable-notice'

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

function renderNotice(
  entry: RuntimeEnvironmentStatus | undefined,
  placementHostClientId: string | null = 'desktop-self'
): void {
  mocks.state.runtimeStatusByEnvironmentId = new Map(entry ? [['env-a', entry]] : [])
  render(
    <ClientHostedBrowserUnavailableNotice
      runtimeEnvironmentId="env-a"
      worktreeId="worktree-a"
      lastCommittedUrl="https://example.internal/"
      placementHostClientId={placementHostClientId}
    />
  )
}

const liveResponse = createCompatibleRuntimeStatusResponse('rt-1')
const live: RuntimeEnvironmentStatus = {
  status: liveResponse.ok ? liveResponse.result : null,
  checkedAt: 1
}

describe('ClientHostedBrowserUnavailableNotice', () => {
  it('re-claims hosting on mount only when reachable and not placed on another desktop', () => {
    renderNotice({ status: null, checkedAt: 1 })
    expect(mocks.ensure).not.toHaveBeenCalled()
    cleanup()

    renderNotice(live, 'desktop-other')
    expect(mocks.ensure).not.toHaveBeenCalled()
    cleanup()

    renderNotice(live)
    expect(mocks.ensure).toHaveBeenCalledTimes(1)
    expect(mocks.ensure).toHaveBeenCalledWith(expect.anything(), 'env-a')
  })

  it('shows plain-language server copy and reveals the caveat behind Details', () => {
    renderNotice(live)

    expect(screen.getByText('This tab runs on your server')).toBeInTheDocument()
    expect(screen.getByText('Open it there to keep going.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Open on server' })).toBeInTheDocument()

    const detailsToggle = screen.getByRole('button', { name: 'Details' })
    expect(detailsToggle).toHaveAttribute('aria-expanded', 'false')
    const caveat = screen.getByText(
      'Opens on the server at this page’s last address. Sign-in state may differ.'
    )
    expect(caveat).not.toBeVisible()

    fireEvent.click(detailsToggle)
    expect(detailsToggle).toHaveAttribute('aria-expanded', 'true')
    expect(caveat).toBeVisible()
  })

  it('says so and omits Open on server when the server has no browser of its own', () => {
    const status = live.status
    if (!status) {
      throw new Error('fixture status missing')
    }
    renderNotice({
      ...live,
      status: {
        ...status,
        capabilities: (status.capabilities ?? []).filter(
          (capability) => capability !== 'browser.screencast.v1'
        )
      }
    })
    expect(screen.getByText('Can’t open this tab here')).toBeInTheDocument()
    expect(screen.getByText('This server has no browser.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Open on server' })).not.toBeInTheDocument()
  })
})
