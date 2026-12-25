import type { AdaptiveLoopConfig } from '../../../src/shared/fork-loops/adaptive-objective'
import type { LoopConfig, LoopSnapshot } from '../../../src/shared/fork-loops/loop-types'
import { HOST_TERMINAL_SURFACE_SEPARATOR } from '../../../src/shared/terminal-surface-id'
import {
  launchHeadlessPairedRuntimeHost,
  type HeadlessPairedRuntimeHost
} from './headless-paired-runtime-host'
import type { FakeLoopAgent } from './idle-loop-agent'
import { waitForWorktree } from './paired-desktop-server-terminal-tab'

export type PairedLoopRun = {
  host: HeadlessPairedRuntimeHost
  worktreeId: string
  hostTabId: string
  loopId: string
  readLoop: () => Promise<LoopSnapshot>
}

/** A server running one loop, in a folder workspace unless `kind` says otherwise. */
export async function startPairedLoopRun(
  agent: FakeLoopAgent,
  folder: string,
  options: {
    name: string
    adaptive?: AdaptiveLoopConfig
    config?: Partial<LoopConfig>
    kind?: 'folder' | 'git'
    extraEnv?: Record<string, string>
  }
): Promise<PairedLoopRun> {
  const host = await launchHeadlessPairedRuntimeHost({
    pinnedServePort: true,
    extraEnv: { PATH: agent.searchPath, ...options.extraEnv },
    initialSettings: { agentCmdOverrides: { claude: agent.command }, disabledTuiAgents: [] }
  })
  try {
    const added = await host.client.call<{ repo: { id: string } }>('repo.add', {
      path: folder,
      kind: options.kind ?? 'folder'
    })
    const worktreeId = await waitForWorktree(host, added.result.repo.id)
    const { result: created } = await host.client.call<LoopSnapshot>(
      'loops:create',
      {
        worktreeId,
        name: options.name,
        agent: 'claude',
        preset: 'until-done',
        config: {
          promptSource: { kind: 'repeat', body: 'keep going' },
          pacing: { kind: 'on-idle' },
          sessionPolicy: 'continue',
          done: {},
          caps: { maxIterations: 50 },
          noProgress: true,
          checkpointCommits: false,
          askBeforeNext: false,
          resumeAtLimitReset: false,
          ...(options.adaptive ? { adaptive: options.adaptive } : {}),
          ...options.config
        }
      },
      { timeoutMs: 60_000 }
    )
    const hostTabId = created.tab?.tabId.split(HOST_TERMINAL_SURFACE_SEPARATOR)[0]
    if (!hostTabId) {
      throw new Error('The server created the loop without a tab')
    }
    return {
      host,
      worktreeId,
      hostTabId,
      loopId: created.id,
      readLoop: async () =>
        (await host.client.call<LoopSnapshot>('loops:get', { loopId: created.id })).result
    }
  } catch (error) {
    await host.dispose()
    throw error
  }
}
