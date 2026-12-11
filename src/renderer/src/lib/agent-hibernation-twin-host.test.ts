import { afterEach, describe, expect, it, vi } from 'vitest'
import type { TerminalAttention } from '../../../shared/runtime-terminal-contracts'
import { runAgentHibernationTick } from './agent-hibernation-coordinator'
import {
  entry,
  installEligibleState,
  installRuntimeListResponses,
  LEAF,
  mockLocalTerminalAttention,
  mockRuntimeEnvironmentCall,
  NOW,
  resetAgentHibernationCoordinatorFixture,
  runtimeListResult,
  tab
} from './agent-hibernation-coordinator-test-fixture'
import { makeWorktree } from '@/store/slices/worktrees-slice-test-fixtures'

afterEach(resetAgentHibernationCoordinatorFixture)

// One repo id + path published by both an SSH host and a managed runtime (mid-migration).
const twinRows = {
  'fixture-repo': [
    makeWorktree({ id: 'wt-bg', repoId: 'fixture-repo', hostId: 'ssh:ssh-1' }),
    makeWorktree({
      id: 'wt-bg',
      repoId: 'fixture-repo',
      hostId: 'local',
      runtimeOwnerEnvironmentId: 'runtime-1'
    })
  ]
}

function installTwin(ptyId: string) {
  return installEligibleState(vi.fn().mockResolvedValue(undefined), {
    worktreesByRepo: twinRows,
    tabsByWorktree: { 'wt-bg': [tab()] },
    terminalLayoutsByTabId: {
      'tab-1': {
        root: { type: 'leaf', leafId: LEAF },
        activeLeafId: LEAF,
        expandedLeafId: null,
        ptyIdsByLeafId: { [LEAF]: ptyId }
      }
    },
    ptyIdsByTabId: { 'tab-1': [ptyId] },
    agentStatusByPaneKey: { [entry().paneKey]: entry() }
  })
}

function listSelectors(): string[] {
  return mockRuntimeEnvironmentCall.mock.calls
    .map(([args]) => args)
    .filter((args) => args.method === 'terminal.list')
    .map((args) => ('selector' in args ? String(args.selector) : ''))
}

function listWithAttention(attention: TerminalAttention, attentionObservedAt = NOW) {
  const result = runtimeListResult(['pty-1'])
  return {
    ...result,
    terminals: result.terminals.map((terminal) => ({ ...terminal, attention })),
    attentionObservedAt
  }
}

describe('agent sleep coordinator with a twin-published worktree', () => {
  it('asks the runtime the PTY names for liveness and hands the pane its exact stop', async () => {
    installRuntimeListResponses(runtimeListResult(['pty-1']), runtimeListResult(['pty-1']))
    const shutdown = installTwin('remote:runtime-1@@pty-1')

    await runAgentHibernationTick()
    await runAgentHibernationTick()

    expect(new Set(listSelectors())).toEqual(new Set(['runtime-1']))
    expect(shutdown).toHaveBeenCalledWith('wt-bg', {
      paneKey: `tab-1:${LEAF}`,
      tabId: 'tab-1',
      leafId: LEAF,
      ptyId: 'remote:runtime-1@@pty-1',
      expectedRuntimePtyId: 'pty-1'
    })
  })

  it('uses fresh attention from the owning runtime before the exact stop', async () => {
    const idle = { shownByPairedClient: false, mobileDriving: false, lastDrivingInputAt: null }
    const visible = { ...idle, shownByPairedClient: true }
    installRuntimeListResponses(
      listWithAttention(idle),
      listWithAttention(idle),
      listWithAttention(visible)
    )
    const shutdown = installTwin('remote:runtime-1@@pty-1')

    await runAgentHibernationTick()
    await runAgentHibernationTick()

    expect(shutdown).not.toHaveBeenCalled()
    expect(listSelectors()).toHaveLength(3)
  })

  it('keeps a draft typed after completion when the paired clock runs behind the client', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
    const remoteNow = NOW - 4_000_000
    const draft = listWithAttention(
      { shownByPairedClient: false, mobileDriving: false, lastDrivingInputAt: remoteNow - 5 },
      remoteNow
    )
    installRuntimeListResponses(draft, draft)
    const shutdown = installTwin('remote:runtime-1@@pty-1')

    await runAgentHibernationTick()
    await runAgentHibernationTick()

    expect(shutdown).not.toHaveBeenCalled()
  })

  it('does not use local attention for a runtime-owned terminal with the same raw id', async () => {
    mockLocalTerminalAttention.mockResolvedValue([
      {
        id: 'pty-1',
        attention: { shownByPairedClient: true, mobileDriving: false, lastDrivingInputAt: null }
      }
    ])
    const idle = listWithAttention({
      shownByPairedClient: false,
      mobileDriving: false,
      lastDrivingInputAt: null
    })
    installRuntimeListResponses(idle, idle, idle)
    const shutdown = installTwin('remote:runtime-1@@pty-1')

    await runAgentHibernationTick()
    await runAgentHibernationTick()

    expect(shutdown).toHaveBeenCalledOnce()
  })

  it('sleeps an SSH terminal only after the paired pane stops showing it', async () => {
    const id = 'ssh:ssh-1@@pty-1'
    mockLocalTerminalAttention.mockResolvedValue([
      {
        id,
        attention: { shownByPairedClient: true, mobileDriving: false, lastDrivingInputAt: null }
      }
    ])
    const shutdown = installTwin(id)
    await runAgentHibernationTick()
    await runAgentHibernationTick()
    expect(shutdown).not.toHaveBeenCalled()

    mockLocalTerminalAttention.mockResolvedValue([
      {
        id,
        attention: { shownByPairedClient: false, mobileDriving: false, lastDrivingInputAt: null }
      }
    ])
    await runAgentHibernationTick()
    await runAgentHibernationTick()
    expect(shutdown).toHaveBeenCalledOnce()
    expect(listSelectors()).toEqual([])
  })

  it('never hibernates a remote PTY whose runtime it cannot name', async () => {
    installRuntimeListResponses()
    const shutdown = installTwin('remote:pty-1')

    await runAgentHibernationTick()
    await runAgentHibernationTick()

    expect(listSelectors()).toEqual([])
    expect(shutdown).not.toHaveBeenCalled()
  })

  it('hibernates an SSH-host PTY locally, without a runtime stop', async () => {
    installRuntimeListResponses()
    const shutdown = installTwin('ssh:ssh-1@@pty-1')

    await runAgentHibernationTick()
    await runAgentHibernationTick()

    expect(listSelectors()).toEqual([])
    expect(shutdown).toHaveBeenCalledWith('wt-bg', {
      paneKey: `tab-1:${LEAF}`,
      tabId: 'tab-1',
      leafId: LEAF,
      ptyId: 'ssh:ssh-1@@pty-1'
    })
  })
})
