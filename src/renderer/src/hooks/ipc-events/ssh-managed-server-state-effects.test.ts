// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SshConnectionState } from '../../../../shared/ssh-types'

const mocks = vi.hoisted(() => ({
  toast: Object.assign(vi.fn(), {
    error: vi.fn(),
    success: vi.fn(),
    loading: vi.fn(() => 'progress'),
    dismiss: vi.fn()
  }),
  fetchReposForAllHosts: vi.fn(async () => undefined)
}))
vi.mock('sonner', () => ({ toast: mocks.toast }))
vi.mock('../../store', () => ({
  useAppStore: {
    getState: () => ({
      fetchReposForAllHosts: mocks.fetchReposForAllHosts,
      sshTargetLabels: new Map([['ssh-1', 'Box']]),
      tabsByWorktree: {},
      ptyIdsByTabId: {},
      terminalLayoutsByTabId: {}
    })
  }
}))

const { applySshManagedServerTransition } = await import('./ssh-managed-server-state-effects')

type Status = SshConnectionState['managedServer']

const offer: Status = {
  kind: 'relay',
  reason: 'relay_terminals_live',
  terminals: 3
}

beforeEach(() => vi.clearAllMocks())

describe('a host the managed server does not serve', () => {
  it('stays silent for a status that only an older host sends', () => {
    applySshManagedServerTransition('ssh-1', offer, offer)
    applySshManagedServerTransition('ssh-1', undefined, {
      kind: 'relay',
      reason: 'relay_terminals_live',
      terminals: 3
    })
    expect(mocks.toast).not.toHaveBeenCalled()
  })

  it('says once that setup was refused, and again only when the reason changes', () => {
    const refused = (detail: string): Status => ({ kind: 'relay', reason: 'refused', detail })
    applySshManagedServerTransition('ssh-1', undefined, refused('projects: app'))
    applySshManagedServerTransition('ssh-1', refused('projects: app'), refused('projects: app'))
    expect(mocks.toast.error).toHaveBeenCalledTimes(1)
    applySshManagedServerTransition('ssh-1', refused('projects: app'), refused('projects: b'))
    expect(mocks.toast.error).toHaveBeenCalledTimes(2)
  })
})
