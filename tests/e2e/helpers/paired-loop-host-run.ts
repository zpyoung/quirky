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

type LoopHostOptions = {
  kind?: 'folder' | 'git'
  extraEnv?: Record<string, string>
}

/** A server for loops with one workspace, a folder unless `kind` says otherwise. */
export async function startPairedLoopHost(
  agent: FakeLoopAgent,
  folder: string,
  { kind = 'folder', extraEnv }: LoopHostOptions = {}
): Promise<Pick<PairedLoopRun, 'host' | 'worktreeId'>> {
  const host = await launchHeadlessPairedRuntimeHost({
    pinnedServePort: true,
    extraEnv: { PATH: agent.searchPath, ...extraEnv },
    initialSettings: { agentCmdOverrides: { claude: agent.command }, disabledTuiAgents: [] }
  })
  try {
    const added = await host.client.call<{ repo: { id: string } }>('repo.add', {
      path: folder,
      kind
    })
    return { host, worktreeId: await waitForWorktree(host, added.result.repo.id) }
  } catch (error) {
    await host.dispose()
    throw error
  }
}

/** The tab a loop works in, as its server names it. */
export function hostTabIdOf(loop: LoopSnapshot): string {
  const hostTabId = loop.tab?.tabId.split(HOST_TERMINAL_SURFACE_SEPARATOR)[0]
  if (!hostTabId) {
    throw new Error('The server created the loop without a tab')
  }
  return hostTabId
}

/** A server running one loop. */
export async function startPairedLoopRun(
  agent: FakeLoopAgent,
  folder: string,
  options: LoopHostOptions & {
    name: string
    adaptive?: AdaptiveLoopConfig
    config?: Partial<LoopConfig>
  }
): Promise<PairedLoopRun> {
  const { host, worktreeId } = await startPairedLoopHost(agent, folder, options)
  try {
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
    return {
      host,
      worktreeId,
      hostTabId: hostTabIdOf(created),
      loopId: created.id,
      readLoop: async () =>
        (await host.client.call<LoopSnapshot>('loops:get', { loopId: created.id })).result
    }
  } catch (error) {
    await host.dispose()
    throw error
  }
}
