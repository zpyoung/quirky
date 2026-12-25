import {
  closeHarnessDatabases,
  createHarness,
  INPUT
} from '../../../src/main/fork-loops/loop-service.test-support'
import { createLoopFrozenInputs } from '../../../src/main/fork-loops/loop-frozen-inputs'
import { LoopService } from '../../../src/main/fork-loops/loop-service'
import { loopStartDraftChecks } from '../../../src/main/fork-loops/loop-start-draft-checks'
import { LoopStartDrafts } from '../../../src/main/fork-loops/loop-start-drafts'
import type { LoopStartsPort } from '../../../src/main/plugins/plugin-reviewed-starts'
import type { LoopSnapshot } from '../../../src/shared/fork-loops/loop-types'
import type { LoopDraftWindowTarget } from '../../../src/shared/plugins/loop-draft-window-target'
import type { LoopHandoffRecord } from '../../../src/main/fork-loops/loop-handoff-records'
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
  /** Settles every turn as soon as its prompt is sent. Without it a turn stays open. */
  endsTurns = false
  private readonly records = createHarness({
    hold: true,
    workspace: { kind: 'folder', runGit: null }
  })
  private drafts: LoopStartDrafts | null = null
  private service: LoopService | null = null

  constructor(
    private readonly profile: string,
    private readonly boundaries: ExitBoundaries
  ) {}

  /** Agent terminals that loops opened. */
  get launches(): number {
    return this.records.state.launches
  }

  /** Every prompt that was written to a loop's agent, oldest first. */
  get prompts(): string[] {
    return this.records.prompts.map(({ prompt }) => prompt)
  }

  /** What each session of a loop was given, as saved. */
  handoffs(loopId: string): LoopHandoffRecord[] {
    return this.records.deps.driverDeps.handoffs.records.list(loopId)
  }

  /** The loop service of the current host process. */
  get owner(): LoopService {
    if (!this.service) {
      throw new Error('No host is running')
    }
    return this.service
  }

  /** Waits until nothing drives the loop. */
  async idle(loopId: string): Promise<LoopSnapshot> {
    const deadline = performance.now() + 10_000
    for (;;) {
      const loop = this.owner.get(loopId)
      if (!loop || performance.now() > deadline) {
        throw new Error(`Loop ${loopId} never came to rest`)
      }
      if (loop.state !== 'running') {
        return loop
      }
      await new Promise((resolve) => setImmediate(resolve))
    }
  }

  /** The loop owner of a new host process. */
  restart(plugins: DraftPlugins): LoopStartsPort {
    const { deps, runtime, state, store } = this.records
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
      },
      driverDeps: {
        ...deps.driverDeps,
        handoffs: {
          ...deps.driverDeps.handoffs,
          readResource: createLoopFrozenInputs(plugins, (loopId) => store.getLoop(loopId)?.name)
        },
        observer: {
          observeIteration: async (args) => {
            if (!this.endsTurns) {
              return deps.driverDeps.observer.observeIteration(args)
            }
            state.clock += 1000
            return { kind: 'settled', settledAt: state.clock }
          }
        }
      }
    })
    this.service = service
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
