import { vi } from 'vitest'
import type { QuirkyRuntimeService } from '../../../../quirky-runtime'

export function configureFederationWorkerRuntime(runtime: QuirkyRuntimeService): void {
  vi.spyOn(runtime, 'validateOrchestrationAgentLauncher').mockImplementation(() => {})
  vi.spyOn(runtime, 'showRepo').mockResolvedValue({ id: 'linux-repo', kind: 'git' } as never)
  vi.spyOn(runtime, 'createManagedWorktree').mockResolvedValue({
    worktree: { id: 'repo::linux-worktree', repoId: 'repo' },
    startupTerminal: { spawned: true, handle: 'term_linux_worker' },
    setupReceipt: {
      requested: 'skip',
      hookFound: true,
      startupPolicy: 'start-immediately',
      state: 'skipped'
    }
  } as never)
  vi.spyOn(runtime, 'listTerminals').mockResolvedValue({
    terminals: [{ handle: 'term_linux_worker', title: 'Codex' }],
    totalCount: 1,
    truncated: false
  } as never)
  vi.spyOn(runtime, 'waitForTerminal').mockResolvedValue({
    handle: 'term_linux_worker',
    condition: 'tui-idle',
    satisfied: true,
    status: 'running',
    exitCode: null
  })
  vi.spyOn(runtime, 'getTerminalPaneKey').mockReturnValue(
    'tab_worker:bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
  )
  vi.spyOn(runtime, 'getTerminalProcessIncarnation').mockReturnValue('linux_runtime:pty:1')
  vi.spyOn(runtime, 'getTerminalOrchestrationCliCommand').mockReturnValue('quirky')
  vi.spyOn(runtime, 'sendTerminalAgentPrompt').mockResolvedValue({
    handle: 'term_linux_worker',
    accepted: true,
    bytesWritten: 1
  })
  vi.spyOn(runtime, 'showTerminal').mockResolvedValue({
    handle: 'term_linux_worker',
    worktreeId: 'repo::linux-worktree',
    status: 'running'
  } as never)
  vi.spyOn(runtime, 'getTerminalLivenessVerdict').mockReturnValue({
    status: 'live',
    ptyIds: ['term_linux_worker']
  })
  vi.spyOn(runtime, 'readTerminal').mockResolvedValue({
    handle: 'term_linux_worker',
    status: 'running',
    entries: [{ cursor: 1, text: 'remote output' }],
    nextCursor: '1',
    limited: false
  } as never)
  vi.spyOn(runtime, 'closeTerminal').mockResolvedValue({
    handle: 'term_linux_worker',
    tabId: 'tab-linux-worker',
    ptyKilled: true
  } as never)
}
