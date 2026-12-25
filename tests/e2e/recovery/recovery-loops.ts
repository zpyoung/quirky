import {
  closeHarnessDatabases,
  createHarness,
  INPUT
} from '../../../src/main/fork-loops/loop-service.test-support'
import { LoopService } from '../../../src/main/fork-loops/loop-service'
import { loopStartDraftChecks } from '../../../src/main/fork-loops/loop-start-draft-checks'
import { LoopStartDrafts } from '../../../src/main/fork-loops/loop-start-drafts'
import type { LoopStartsPort } from '../../../src/main/plugins/plugin-reviewed-starts'
import type { LoopSnapshot } from '../../../src/shared/fork-loops/loop-types'
import type { LoopDraftWindowTarget } from '../../../src/shared/plugins/loop-draft-window-target'
import type { ExitBoundaries } from './exit-boundaries'

type DraftPlugins = Parameters<typeof loopStartDraftChecks>[0]

/**
 * The real loop service, drafts and checks. Only their agent terminal is replaced, by a counter
 * with the same exit points as `CountedAgentRuntime`. Loops and agents outlive every simulated
 * restart; the drafts live in the host's memory, so they don't.
 */
export class RecoveryLoops {
  /** What New loop was filled in with, oldest first. No window draws it here. */
  readonly shown: LoopDraftWindowTarget[] = []
  /** Times a launch reached the agent boundary. */
  launchRequests = 0
  private readonly records = createHarness({
    hold: true,
    workspace: { kind: 'folder', runGit: null }
  })
  private drafts: LoopStartDrafts | null = null

  constructor(
    private readonly profile: string,
    private readonly boundaries: ExitBoundaries
  ) {}

  /** Agent terminals that loops opened. */
  get launches(): number {
    return this.records.state.launches
  }

  /** The loop owner of a new host process. */
  restart(plugins: DraftPlugins): LoopStartsPort {
    const { deps, runtime, store } = this.records
    const service = new LoopService({
      ...deps,
      runtime: {
        ...runtime,
        launchAgentTerminal: async () => {
          this.launchRequests += 1
          await this.boundaries.cross('agent.launchTerminal requested')
          const terminal = await runtime.launchAgentTerminal()
          await this.boundaries.cross('agent.launchTerminal performed')
          return terminal
        }
      }
    })
    const drafts = new LoopStartDrafts({
      ...loopStartDraftChecks(plugins),
      profileDirectory: () => this.profile,
      create: (input, start) => service.create(input, start),
      findLoop: (loopId) => {
        const loop = service.get(loopId)
        return loop && { name: loop.name, hasIterated: store.listIterations(loopId).length > 0 }
      }
    })
    this.drafts = drafts
    return {
      open: (draft) => drafts.open(draft, (target) => this.shown.push(target) > 0),
      read: (operation, withdraw) => drafts.read(operation, withdraw)
    }
  }

  /** Presses Start loop in the dialog that shows this draft. */
  async startLoop(target: LoopDraftWindowTarget | undefined): Promise<LoopSnapshot> {
    if (!this.drafts || !target) {
      throw new Error('New loop was never filled in')
    }
    const { operationId, worktreeId, name, prompt } = target
    const promptSource = { kind: 'repeat' as const, body: prompt }
    const input = { ...INPUT, worktreeId, name, config: { ...INPUT.config, promptSource } }
    return this.drafts.create(input, operationId, false)
  }

  close(): void {
    closeHarnessDatabases()
  }
}
