import { randomUUID } from 'node:crypto'
import { decideAdaptive } from '../../shared/fork-loops/adaptive-decision'
import { decisionBasis } from '../../shared/fork-loops/adaptive-decision-record'
import {
  evidenceScopeOf,
  settledIterationsOf
} from '../../shared/fork-loops/adaptive-evidence-groups'
import type {
  LoopObservation,
  NewLoopObservation
} from '../../shared/fork-loops/adaptive-observation'
import { describeObjectiveForWorker } from '../../shared/fork-loops/adaptive-worker-status'
import {
  decideNext,
  type DecideNextInput,
  type LoopAction
} from '../../shared/fork-loops/loop-decision'
import { LIMIT_RESET_GRACE_MS } from '../../shared/fork-loops/loop-decision-rules'
import type { IterationEvidence } from '../../shared/fork-loops/loop-types'
import { structuralValuesEqual } from '../../shared/structural-value-equality'
import type { StoredIteration, StoredLoop } from './loop-database'
import type { LoopDriverDeps, LoopTargets } from './loop-driver-types'
import { isLoopFile } from './loop-iteration-evidence'
import { claimQueueItem } from './loop-queue-claim'
import { observeSignals } from './loop-signal-observer'

const TREE_INPUT = 'tree:'
const WORKSPACE_UNREADABLE = 'the workspace state could not be read'
const CHANGED_FILES_SHOWN = 3

export type Attempt = Pick<StoredIteration, 'n' | 'attempt'>
type InputIdentity = { id: string | null; changedFiles: string[] }

/**
 * The adaptive half of a loop's driver: measures signals on this host, files the observations and
 * decides from what is stored. It keeps only what a restart must not trust: which workspace state
 * is current, and the last agent message.
 */
export class LoopObjectiveRunner {
  private attemptsSince = 0
  /** Undefined until measured; a workspace may have changed while no one was watching it. */
  private input: string | null | undefined = undefined
  /** Stands in for a tree id in a folder, where nothing can prove a later state is the same. */
  private folderInput = ''
  /** The attempt that left `folderInput` behind; null when nobody vouches for it, as after a pause. */
  private folderLeftBy: Attempt | null = null
  private lastAssistantMessage: string | undefined = undefined
  /** Read once per round: a waiting loop decides every second, and only this runner adds any. */
  private recorded: LoopObservation[] | null = null
  private usageLimit: IterationEvidence['usageLimit'] = null

  constructor(
    private readonly loopId: string,
    private readonly deps: LoopDriverDeps,
    private readonly now: () => number
  ) {}

  /**
   * Call on start and resume: earlier failed measurements stop counting against the loop.
   * `reviewed` is the attempt whose workspace a person just approved by resuming.
   */
  begin(reviewed: Attempt | null): void {
    this.attemptsSince = this.now()
    this.lastAssistantMessage = undefined
    this.usageLimit = null
    this.workspaceMayHaveChanged(reviewed)
  }

  iterationEnded(attempt: Attempt, lastAssistantMessage: string | undefined): void {
    this.lastAssistantMessage = lastAssistantMessage
    this.workspaceMayHaveChanged(attempt)
  }

  /** Decides, and files and publishes the explanation when it differs from the last one. */
  async decide(readInput: () => DecideNextInput): Promise<LoopAction> {
    if (this.input === undefined) {
      this.input = await this.measureInput()
    }
    const { store } = this.deps
    // read after the await so a stop, an edit or a queue change made meanwhile is honored
    const base = readInput()
    const loop = this.row()
    const { adaptive } = base.loop
    if (!adaptive || !loop.objective) {
      return decideNext(base)
    }
    const input = {
      ...base,
      // a watch can act days after its last iteration, when the limit that one ended under is history
      latest: base.latest && { ...base.latest, usageLimit: this.usageLimitAt(base.now, loop) },
      adaptive: {
        objective: loop.objective,
        observations: this.observations(),
        currentInput: this.input,
        attemptsSince: this.attemptsSince,
        reviewedHitsThrough: loop.reviewedHitsThrough
      }
    }
    const { action, explanation } = decideAdaptive(input, adaptive)
    const previous = store.listDecisions(this.loopId, 1).at(-1)
    if (!previous || !structuralValuesEqual(previous.explanation, explanation)) {
      store.recordDecision(this.loopId, {
        at: input.now,
        explanation,
        basis: decisionBasis(input)
      })
      this.deps.changed(this.loopId)
    }
    return action
  }

  /** Runs one measuring round; a round the abort signal cut short is dropped whole. */
  async observe(
    action: Extract<LoopAction, { kind: 'observe' }>,
    signal: AbortSignal
  ): Promise<void> {
    const { store, tools } = this.deps
    if (action.claim) {
      claimQueueItem(store, this.loopId, action.claim, false)
    }
    const loop = this.row()
    const { adaptive } = loop.config
    if (!adaptive || !loop.objective) {
      return
    }
    const scope = evidenceScopeOf(loop.config, store.listQueue(this.loopId))
    const targets = await this.targets(loop)
    const before = await this.readInput(targets, this.input ?? null)
    const observations = await observeSignals({
      loop,
      adaptive,
      signalIds: action.signals,
      scope,
      objectiveRevision: loop.objective.revision,
      iteration: settledIterationsOf(store.listIterations(this.loopId), scope).at(-1) ?? null,
      lastAssistantMessage: this.lastAssistantMessage,
      isAsLeftBy: async (iteration) =>
        (await this.isAsLeftBy(iteration, before.id, targets)) &&
        // an earlier check of this round may have written files, which would discard the verdict
        (await this.readInput(targets, before.id)).id === before.id,
      input: before.id,
      targets,
      tools,
      signal,
      now: this.now
    })
    if (observations === null) {
      return
    }
    // a watch samples the running system, so edits beside it do not spoil a sample
    if (adaptive.objective.kind === 'maintain') {
      this.input = before.id
      this.record(observations)
      return
    }
    const after = await this.readInput(targets, before.id)
    this.input = after.id
    this.record(
      after.id !== null && after.id === before.id
        ? observations
        : observations.map((observation) => spoiled(observation, after))
    )
  }

  /** The objective lines of the next prompt. */
  workerStatus(): string[] {
    const { store } = this.deps
    const { adaptive } = this.row().config
    const last = store.listDecisions(this.loopId, 1).at(-1)
    return adaptive && last
      ? describeObjectiveForWorker(
          adaptive,
          last.explanation,
          this.observations().filter(({ seq }) => last.explanation.evidence.includes(seq))
        )
      : []
  }

  /** The limit in force at `now`; one that has just reset holds until the grace a wait gives it ends. */
  private usageLimitAt(now: number, loop: StoredLoop): IterationEvidence['usageLimit'] {
    const read = this.deps.tools.readUsageLimit(loop.agent)
    const resetAt = this.usageLimit?.resetsAt ?? null
    const inGrace =
      loop.config.resumeAtLimitReset &&
      resetAt !== null &&
      resetAt <= now &&
      now < resetAt + LIMIT_RESET_GRACE_MS
    if (read !== null || !inGrace) {
      this.usageLimit = read
    }
    return this.usageLimit
  }

  private observations(): LoopObservation[] {
    this.recorded ??= this.deps.store.listObservations(this.loopId)
    return this.recorded
  }

  private record(observations: NewLoopObservation[]): void {
    this.recorded = null
    this.deps.store.recordObservations(this.loopId, observations)
  }

  private row(): StoredLoop {
    const loop = this.deps.store.getLoop(this.loopId)
    if (!loop) {
      throw new Error(`Loop ${this.loopId} not found`)
    }
    return loop
  }

  private targets(loop: StoredLoop): Promise<LoopTargets | null> {
    return this.deps.targets(loop.worktreeId).catch(() => null)
  }

  private workspaceMayHaveChanged(leftBy: Attempt | null): void {
    this.input = undefined
    this.folderInput = `session:${randomUUID()}`
    this.folderLeftBy = leftBy
  }

  private async measureInput(): Promise<string | null> {
    const known = this.observations().at(-1)?.input ?? null
    return (await this.readInput(await this.targets(this.row()), known)).id
  }

  /** Identifies the workspace, treating the loop's own notes and log as no change from `known`. */
  private async readInput(
    targets: LoopTargets | null,
    known: string | null
  ): Promise<InputIdentity> {
    if (!targets) {
      return { id: null, changedFiles: [] }
    }
    const { workspace } = targets
    if (workspace.kind !== 'git' || !workspace.runGit) {
      return { id: this.folderInput, changedFiles: [] }
    }
    const tree = await this.deps.tools.snapshotTree(workspace)
    if (!tree) {
      return { id: null, changedFiles: [] }
    }
    const id = `${TREE_INPUT}${tree.treeId}`
    if (known === null || !known.startsWith(TREE_INPUT)) {
      return { id, changedFiles: [] }
    }
    const changedFiles = await this.changedFiles(
      known.slice(TREE_INPUT.length),
      tree.treeId,
      workspace
    )
    return { id: changedFiles?.length === 0 ? known : id, changedFiles: changedFiles ?? [] }
  }

  /** Whether `input` is the workspace as `iteration` left it, as far as this host can tell. */
  private async isAsLeftBy(
    iteration: StoredIteration,
    input: string | null,
    targets: LoopTargets | null
  ): Promise<boolean> {
    if (!targets || input === null) {
      return false
    }
    if (!input.startsWith(TREE_INPUT)) {
      const leftBy = this.folderLeftBy
      return leftBy?.n === iteration.n && leftBy.attempt === iteration.attempt
    }
    const changedFiles =
      iteration.treeAfter === null
        ? null
        : await this.changedFiles(
            iteration.treeAfter,
            input.slice(TREE_INPUT.length),
            targets.workspace
          )
    return changedFiles?.length === 0
  }

  /** What differs between two trees besides the loop's own notes and log; null when unmeasured. */
  private async changedFiles(
    before: string,
    after: string,
    workspace: LoopTargets['workspace']
  ): Promise<string[] | null> {
    if (before === after) {
      return []
    }
    const diff = await this.deps.tools.diffTrees(
      { treeId: before, headSha: null },
      { treeId: after, headSha: null },
      workspace
    )
    return diff && diff.files.filter((file) => !isLoopFile(file))
  }
}

/** The files moved under the measurement, so it describes neither the old state nor the new one. */
function spoiled(observation: NewLoopObservation, after: InputIdentity): NewLoopObservation {
  const files = after.changedFiles.slice(0, CHANGED_FILES_SHOWN).join(', ')
  return {
    ...observation,
    input: after.id,
    value: {
      kind: 'unknown',
      reason:
        after.id === null
          ? WORKSPACE_UNREADABLE
          : `the workspace changed while it was being checked${files ? `: ${files}` : ''}`
    },
    reliability: 'unavailable'
  }
}
