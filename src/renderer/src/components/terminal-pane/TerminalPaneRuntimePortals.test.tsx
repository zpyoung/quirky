// @vitest-environment happy-dom

import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import {
  runtimeEnvironmentStatusFromSnapshot,
  type RuntimeHostBlockedReason
} from '../../../../shared/runtime-host-status'
import type { PublicKnownRuntimeEnvironment } from '../../../../shared/runtime-environments'
import { runtimeOwnedRepoState } from '../../store/slices/store-test-helpers'
import { TerminalPaneRecoveryPortals } from './TerminalPaneRuntimePortals'
import type { PtyTransport } from './pty-transport-types'
import type { VisiblePtyRecoveryState } from './terminal-remote-runtime-recovery-ui-state'

vi.mock('@/i18n/i18n', () => ({
  translate: (_key: string, fallback: string) => fallback
}))

const owner: PublicKnownRuntimeEnvironment = {
  id: 'managed-runtime',
  name: 'Managed server',
  createdAt: 1,
  updatedAt: 1,
  lastUsedAt: null,
  runtimeId: null,
  pairingRevision: 1,
  preferredEndpointId: 'ws',
  endpoints: [],
  quirkydDeployment: {
    sshTargetId: 'target',
    sshTargetGeneration: 1,
    localPort: 4000,
    remotePort: 4001
  }
}
const worktreeId = 'managed-repo::/scratch/workspace'
const connect = vi.fn()
const localSshConnect = vi.fn()
const initial = useAppStore.getState()

beforeEach(() => {
  vi.resetAllMocks()
  vi.stubGlobal('api', { runtimeEnvironments: { connect }, ssh: { connect: localSshConnect } })
  useAppStore.setState(
    runtimeOwnedRepoState(owner.id, 'managed-repo', '/scratch/workspace', {
      runtimeEnvironments: [owner],
      runtimeStatusByEnvironmentId: new Map()
    })
  )
})

afterEach(() => {
  cleanup()
  useAppStore.setState(initial, true)
  vi.unstubAllGlobals()
})

function refusePairing(blockedReason: RuntimeHostBlockedReason): void {
  useAppStore.setState({
    runtimeStatusByEnvironmentId: new Map([
      [
        owner.id,
        runtimeEnvironmentStatusFromSnapshot({
          environmentId: owner.id,
          pairingRevision: 1,
          sequence: 1,
          checkedAt: Date.now(),
          status: null,
          verification: 'blocked',
          blockedReason,
          transport: 'disconnected'
        })
      ]
    ])
  })
}

function mountPane({ environmentId = owner.id, signIn = false } = {}) {
  const state: VisiblePtyRecoveryState = {
    phase: 'backoff',
    epoch: 1,
    attempt: 0,
    ...(signIn ? { reason: 'ssh-sign-in' } : {})
  }
  const retryRecovery = vi.fn(() => true)
  const transport: PtyTransport = {
    connect: vi.fn<PtyTransport['connect']>(),
    attach: vi.fn<PtyTransport['attach']>(),
    disconnect: vi.fn<PtyTransport['disconnect']>(),
    getPtyId: () => `remote:${environmentId}@@held-terminal`,
    isConnected: () => false,
    sendInput: vi.fn<PtyTransport['sendInput']>(),
    sendInputImmediate: vi.fn<PtyTransport['sendInputImmediate']>(),
    resize: vi.fn<PtyTransport['resize']>(),
    getRuntimeEnvironmentId: () => environmentId,
    getRecoveryState: () => state,
    retryRecovery
  }
  const pane = document.createElement('div')
  const transports = new Map([[1, transport]])
  const view = render(
    <TerminalPaneRecoveryPortals
      controller={{
        isVisible: true,
        showSshReconnectOverlay: false,
        worktreeId,
        managedPanes: [{ id: 1, container: pane }],
        ptyRecoveryStatesByPaneId: { 1: state },
        paneTransportsRef: { current: transports }
      }}
    />
  )
  view.container.append(pane)
  return { transports, transport, retryRecovery }
}

describe('managed terminal reconnect actions', () => {
  it.each(['reconnect', 'sign in'] as const)(
    'does not fall through after a refused %s',
    async (action) => {
      const signIn = action === 'sign in'
      if (!signIn) {
        refusePairing('access-revoked')
      }
      const { retryRecovery } = mountPane({ signIn })
      connect.mockResolvedValue({ ok: false })
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: signIn ? 'Sign in' : 'Reconnect' }))
      })
      expect(connect).toHaveBeenCalledExactlyOnceWith({ selector: owner.id })
      expect(retryRecovery).not.toHaveBeenCalled()
      expect(localSshConnect).not.toHaveBeenCalled()
    }
  )

  it('does not offer the workspace owner’s action for a different transport', () => {
    refusePairing('server-replaced')
    mountPane({ environmentId: 'different-environment' })
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
    expect(connect).not.toHaveBeenCalled()
  })

  it.each(['unchanged', 'replacement-pane', 'replacement-pairing', 'replacement-server'] as const)(
    'settles the sign-in response only for the original owner: %s',
    async (control) => {
      const pending = Promise.withResolvers<{ ok: boolean }>()
      connect.mockReturnValue(pending.promise)
      const { transports, transport, retryRecovery } = mountPane({ signIn: true })
      fireEvent.click(screen.getByRole('button', { name: 'Sign in' }))
      const successorRetry = vi.fn(() => true)
      if (control === 'replacement-pane') {
        transports.set(1, { ...transport, retryRecovery: successorRetry })
      } else if (control === 'replacement-pairing') {
        act(() => useAppStore.setState({ runtimeEnvironments: [{ ...owner, pairingRevision: 2 }] }))
      } else if (control === 'replacement-server') {
        act(() => refusePairing('server-replaced'))
      }
      await act(async () => pending.resolve({ ok: true }))
      expect(connect).toHaveBeenCalledExactlyOnceWith({ selector: owner.id })
      expect(retryRecovery).toHaveBeenCalledTimes(control === 'unchanged' ? 1 : 0)
      expect(successorRetry).not.toHaveBeenCalled()
      expect(localSshConnect).not.toHaveBeenCalled()
    }
  )

  it('opens only the exact replaced server settings, without connecting', () => {
    refusePairing('server-replaced')
    const { retryRecovery } = mountPane({ signIn: true })
    fireEvent.click(screen.getByRole('button', { name: 'Open server settings' }))
    expect(useAppStore.getState().settingsNavigationTarget).toEqual({
      pane: 'servers',
      repoId: null,
      sectionId: owner.id
    })
    expect(connect).not.toHaveBeenCalled()
    expect(retryRecovery).not.toHaveBeenCalled()
    expect(localSshConnect).not.toHaveBeenCalled()
  })
})
