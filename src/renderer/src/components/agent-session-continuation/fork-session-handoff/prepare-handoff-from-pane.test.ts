import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { Terminal } from '@xterm/headless'
import type { ManagedPane } from '@/lib/pane-manager/pane-manager'
import { resolveOwner } from '@/lib/resolve-owner'
import { prepareAgentSessionContinuationFromPane as prepareUpstreamAgentSessionContinuationFromPane } from '../../terminal-pane/terminal-agent-session-continuation'
import {
  isForkSessionHandoffRequest,
  prepareAgentSessionContinuationFromPane
} from './prepare-handoff-from-pane'

const { storeState } = vi.hoisted(() => ({
  storeState: {
    marker: 'state',
    agentStatusByPaneKey: {
      'tab-1:11111111-1111-4111-8111-111111111111': {
        providerSession: { key: 'session_id', id: 'provider-session-1' }
      }
    }
  }
}))

vi.mock('@/store', () => ({ useAppStore: { getState: () => storeState } }))
vi.mock('@/lib/resolve-owner', () => ({
  resolveOwner: vi.fn(() => ({
    kind: 'resolved',
    owner: { endpoint: { kind: 'self' }, at: 'ssh:dev-box' }
  }))
}))
vi.mock('../../terminal-pane/terminal-agent-session-continuation', () => ({
  prepareAgentSessionContinuationFromPane: vi.fn()
}))

const upstreamRequest = {
  source: { capturedText: '', sourceAgent: 'claude' as const },
  worktreeId: 'repo::/worktree',
  groupId: 'group-1',
  workspacePath: '/worktree',
  initialCwd: '/worktree',
  launchSource: 'terminal_context_menu' as const
}

function makePane(): ManagedPane {
  const terminal = new Terminal({ cols: 80, rows: 4 })
  onTestFinished(() => terminal.dispose())
  // SAFETY: For the handoff, the fixture only needs a leaf ID and a readable xterm buffer.
  return {
    leafId: '11111111-1111-4111-8111-111111111111',
    terminal
  } as unknown as ManagedPane
}

describe('prepareAgentSessionContinuationFromPane', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(prepareUpstreamAgentSessionContinuationFromPane).mockReturnValue(upstreamRequest)
  })

  it('wraps the upstream capture and adds pane and host identity', async () => {
    const pane = makePane()
    const result = prepareAgentSessionContinuationFromPane({
      pane,
      tabId: 'tab-1',
      worktreeId: 'repo::/worktree',
      groupId: 'group-1',
      workspacePath: '/worktree',
      initialCwd: '/worktree'
    })

    expect(prepareUpstreamAgentSessionContinuationFromPane).toHaveBeenCalledOnce()
    expect(resolveOwner).toHaveBeenCalledWith(storeState, { workspaceId: 'repo::/worktree' })
    expect(result?.forkSource).toMatchObject({
      sourcePaneKey: 'tab-1:11111111-1111-4111-8111-111111111111',
      sourceWorktreeId: 'repo::/worktree',
      anchorWorktreeId: 'repo::/worktree',
      sourceExecutionHostId: 'ssh:dev-box',
      providerSessionId: 'provider-session-1',
      vaultSessionId: null,
      vaultAgent: null
    })
    const { promise, resolve } = Promise.withResolvers<void>()
    pane.terminal.write('latest\x1b[2Cscrollback', resolve)
    await promise
    expect(result?.forkSource?.capturePaneScrollback?.()).toBe('latest  scrollback')
    expect(result && isForkSessionHandoffRequest(result)).toBe(true)
  })

  it('passes an upstream null through without deriving fork fields', () => {
    vi.mocked(prepareUpstreamAgentSessionContinuationFromPane).mockReturnValue(null)

    const result = prepareAgentSessionContinuationFromPane({
      pane: makePane(),
      tabId: 'tab-1',
      worktreeId: 'repo::/worktree',
      groupId: null,
      workspacePath: '/worktree',
      initialCwd: '/worktree'
    })

    expect(result).toBeNull()
    expect(resolveOwner).not.toHaveBeenCalled()
  })

  it('reports a runtime-owned source by its server host id', () => {
    vi.mocked(resolveOwner).mockReturnValueOnce({
      kind: 'resolved',
      owner: { endpoint: { kind: 'environment', environmentId: 'env-1' }, at: 'local' }
    })
    const result = prepareAgentSessionContinuationFromPane({
      pane: makePane(),
      tabId: 'tab-1',
      worktreeId: 'repo::/worktree',
      groupId: 'group-1',
      workspacePath: '/worktree',
      initialCwd: '/worktree'
    })

    expect(result?.forkSource?.sourceExecutionHostId).toBe('runtime:env-1')
  })

  it('leaves the source host unknown when two hosts publish the workspace', () => {
    vi.mocked(resolveOwner).mockReturnValueOnce({ kind: 'ambiguous' })
    const result = prepareAgentSessionContinuationFromPane({
      pane: makePane(),
      tabId: 'tab-1',
      worktreeId: 'repo::/worktree',
      groupId: 'group-1',
      workspacePath: '/worktree',
      initialCwd: '/worktree'
    })

    expect(result?.forkSource?.sourceExecutionHostId).toBeNull()
  })
})
