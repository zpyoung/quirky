import { randomUUID } from 'node:crypto'
import { countedProgress, groupOutcomes } from '../../shared/fork-loops/adaptive-assessment'
import { decideAdaptive } from '../../shared/fork-loops/adaptive-decision'
import { decisionBasis } from '../../shared/fork-loops/adaptive-decision-record'
import {
  collectScopeEvidence,
  evidenceScopeOf,
  latestIterationGroups,
  LOOP_EVIDENCE_SCOPE,
  settledIterationsOf
} from '../../shared/fork-loops/adaptive-evidence-groups'
import type {
  LoopObservation,
  NewLoopObservation,
  ObjectiveExplanation,
  ProgressVerdict
} from '../../shared/fork-loops/adaptive-observation'
import { tradeoffMetrics } from '../../shared/fork-loops/adaptive-objective'
import type { LoopAttempt } from '../../shared/fork-loops/loop-checkpoint'
import {
  describeObjectiveFailures,
  describeObjectiveGoal
} from '../../shared/fork-loops/adaptive-worker-status'
import {
  decideNext,
  type DecideNextInput,
  type LoopAction
} from '../../shared/fork-loops/loop-decision'
import { LIMIT_RESET_GRACE_MS } from '../../shared/fork-loops/loop-decision-rules'
import { knownProgress } from '../../shared/fork-loops/loop-known-progress'
import type { IterationEvidence } from '../../shared/fork-loops/loop-types'
import { structuralValuesEqual } from '../../shared/structural-value-equality'
import type { StoredIteration, StoredLoop } from './loop-database'
import { readHistory } from './loop-decision-input'
import { measurementEnvironment } from './loop-measurement-environment'
import {
  LoopCheckpointRecorder,
  type CheckpointDecision,
  type IterationEnd
} from './loop-checkpoint-recorder'
import type { IterationContext, LoopDriverDeps, LoopTargets } from './loop-driver-types'
import { isLoopFile } from './loop-iteration-evidence'
import { claimQueueItem } from './loop-queue-claim'
import { readOutputs } from './loop-output-files'
import { LoopReferee } from './loop-referee'
import { observeSignals } from './loop-signal-observer'
import { parseWorkspaceInput, workspaceInput } from './loop-workspace-input'

const WORKSPACE_UNREADABLE = 'the workspace state could not be read'
const CHANGED_FILES_SHOWN = 3

export type Attempt = Pick<StoredIteration, 'n' | 'attempt'>
export type ObjectiveStatus = {
  goal: string[]
  failures: string[]
  restored: string[]
  input: string | null
}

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
  /** The attempt that left what no tree can show; null when nobody vouches for it, as after a pause. */
  private leftBy: Attempt | null = null
  private lastAssistantMessage: string | undefined = undefined
  /** Read once per round: a waiting loop decides every second, and only this runner adds any. */
  private recorded: LoopObservation[] | null = null
  private usageLimit: IterationEvidence['usageLimit'] = null
  private readonly recorder: LoopCheckpointRecorder | null
  private readonly referee: LoopReferee | null

  constructor(
    private readonly loopId: string,
    private readonly deps: LoopDriverDeps,
    private readonly now: () => number
  ) {
    const { checkpoints, referee } = deps
    this.recorder = checkpoints
      ? new LoopCheckpointRecorder(loopId, { ...deps, checkpoints })
      : null
    this.referee = referee ? new LoopReferee(loopId, { ...deps, referee }, now) : null
  }

  /**
   * Call on start and resume: earlier failed measurements stop counting against the loop.
   * `reviewed` is the attempt whose workspace a person just approved by resuming.
   */
  begin(reviewed: Attempt | null): void {
    this.attemptsSince = this.now()
    this.referee?.begin()
    this.lastAssistantMessage = undefined
    this.usageLimit = null
    this.workspaceMayHaveChanged(this.recorder?.restoredAfter(reviewed) ? null : reviewed)
  }

  async iterationSending(ctx: IterationContext): Promise<void> {
    await this.recorder?.iterationSending(ctx)
  }

  promptNotSent(ctx: IterationContext): void {
    this.recorder?.promptNotSent(ctx)
  }

  async iterationEnded(
    ctx: IterationContext,
    end: IterationEnd & { lastAssistantMessage: string | undefined }
  ): Promise<void> {
    this.lastAssistantMessage = end.lastAssistantMessage
    this.workspaceMayHaveChanged({ n: ctx.n, attempt: ctx.attempt })
    await this.recorder?.iterationEnded(ctx, end)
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
    const file = (filed: ObjectiveExplanation): void => {
      const previous = store.listDecisions(this.loopId, 1).at(-1)
      if (!previous || !structuralValuesEqual(previous.explanation, filed)) {
        store.recordDecision(this.loopId, {
          at: input.now,
          explanation: filed,
          basis: decisionBasis(input)
        })
        this.deps.changed(this.loopId)
      }
    }
    file(explanation)
    const recorder = base.loop.checkpoints ? this.recorder : null
    const referee = base.loop.referee ? this.referee : null
    if ((!recorder && !referee) || action.kind === 'observe') {
      return action
    }
    const stands = (): boolean =>
      structuralValuesEqual(readInput().hold, base.hold) && this.row().updatedAt === loop.updatedAt
    let checked: CheckpointDecision = (await recorder?.afterDecision({
      loop: this.row(),
      input,
      action,
      explanation,
      iteration: this.lastAttempt(explanation.scope ?? LOOP_EVIDENCE_SCOPE),
      workspaceInput: this.input,
      stands
    })) ?? { kind: 'proceed' }
    if (referee && checked.kind === 'proceed' && stands()) {
      const advised = await referee.afterDecision({ loop, input, action, explanation, stands })
      if (advised.kind === 'wait') {
        return { kind: 'wait', until: advised.until, reason: 'pacing' }
      }
      if (advised.kind === 'escalate') {
        const { detail } = advised
        file({ ...explanation, outcome: 'best-effort', reason: 'no-progress', detail })
        return { kind: 'pause', reason: 'no-progress', detail }
      }
      if (advised.kind === 'backtrack' && this.recorder) {
        const { checkpoint, why } = advised
        checked = await this.recorder.goBackOnAdvice(this.row(), checkpoint, why, stands)
      }
    }
    if (checked.kind === 'restored') {
      this.workspaceMayHaveChanged(null)
      this.deps.changed(this.loopId)
      return this.decide(readInput)
    }
    if (checked.kind === 'overtaken' || !stands()) {
      return this.decide(readInput)
    }
    if (checked.kind === 'pause') {
      const reason = 'checkpoint-recovery'
      file({ ...explanation, outcome: 'paused', reason, detail: checked.detail })
      if (checked.proposal) {
        this.deps.propose?.(this.loopId, checked.proposal)
      }
      return { kind: 'pause', reason, detail: checked.detail }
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
    if (action.compare && before.id !== this.input) {
      // the metric says nothing about this state yet, so there is no tie for a comparison to break
      this.input = before.id
      return
    }
    const observations = await observeSignals({
      loop,
      adaptive,
      signalIds: action.signals,
      ...(action.compare ? { compare: action.compare } : {}),
      scope,
      objectiveRevision: loop.objective.revision,
      iteration: this.lastSettled(scope),
      lastAssistantMessage: this.lastAssistantMessage,
      isAsLeftBy: async (iteration) =>
        (await this.isAsLeftBy(iteration, before.id, targets)) &&
        // an earlier check of this round may have written files, which would discard the verdict
        (await this.readInput(targets, before.id)).id === before.id,
      input: before.id,
      ...(targets && tradeoffMetrics(adaptive.objective).length > 0
        ? { environment: measurementEnvironment(targets.check) }
        : {}),
      targets,
      tools,
      meter: this.deps.meterFor?.({ loopId: this.loopId, reason: action.reason }),
      signal,
      now: this.now
    })
    if (observations === null) {
      return
    }
    // a watch samples the running system, so edits beside it do not spoil a sample
    if (adaptive.objective.kind === 'maintain') {
      this.input = before.id
      this.record(observations, loop.restoreEpoch)
      return
    }
    const after = await this.readInput(targets, before.id)
    this.input = after.id
    this.record(
      after.id !== null && after.id === before.id
        ? observations
        : observations.map((observation) => spoiled(observation, after)),
      loop.restoreEpoch
    )
  }

  /** The objective lines of the next prompt. */
  workerStatus(): string[] {
    const { goal, failures, restored } = this.objectiveStatus()
    return [...goal, ...failures, ...restored]
  }

  /** The same lines apart, with the workspace state the failures were measured on. */
  objectiveStatus(): ObjectiveStatus {
    const { adaptive } = this.row().config
    const last = this.deps.store.listDecisions(this.loopId, 1).at(-1)
    if (!adaptive || !last) {
      return { goal: [], failures: [], restored: [], input: null }
    }
    const { explanation } = last
    const cited = this.observations().filter(({ seq }) => explanation.evidence.includes(seq))
    return {
      goal: describeObjectiveGoal(adaptive, explanation, cited),
      failures: describeObjectiveFailures(adaptive, explanation, cited),
      restored: this.recorder?.workerNote(this.lastAttempt(LOOP_EVIDENCE_SCOPE)) ?? [],
      input: this.input ?? null
    }
  }

  /** How the last settled attempt did, as the referee reads it; null when nothing was measured. */
  lastProgress(): ProgressVerdict | null {
    const loop = this.row()
    const { adaptive } = loop.config
    if (!adaptive || !loop.objective) {
      return null
    }
    const { kind } = adaptive.objective
    if (kind === 'maintain') {
      // a watch judges its samples, never one repair against another
      const last = this.deps.store.listDecisions(this.loopId, 1).at(-1)?.explanation
      return last?.progress ? knownProgress(kind, last.progress, last.unmet) : null
    }
    const evidence = collectScopeEvidence(
      {
        objective: loop.objective,
        observations: this.observations(),
        currentInput: this.input ?? null,
        attemptsSince: this.attemptsSince
      },
      readHistory(this.deps, this.loopId),
      evidenceScopeOf(loop.config, this.deps.store.listQueue(this.loopId))
    )
    const [group] = latestIterationGroups(evidence, 1)
    const outcome = group && groupOutcomes(adaptive, evidence).get(group)
    if (!outcome) {
      return null
    }
    // the first result has nothing before it to be better or worse than
    return outcome.verdict === 'unknown' ? 'unknown' : countedProgress(outcome)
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

  private record(observations: NewLoopObservation[], restoreEpoch: number): void {
    this.recorded = null
    if (this.deps.store.recordObservations(this.loopId, observations, restoreEpoch).length === 0) {
      this.workspaceMayHaveChanged(null)
    }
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

  private lastAttempt(scope: string): LoopAttempt | null {
    const row = this.lastSettled(scope)
    return row && { n: row.n, attempt: row.attempt }
  }

  private lastSettled(scope: string): StoredIteration | null {
    return settledIterationsOf(this.deps.store.listIterations(this.loopId), scope).at(-1) ?? null
  }

  private workspaceMayHaveChanged(leftBy: Attempt | null): void {
    this.input = undefined
    this.folderInput = `session:${randomUUID()}`
    this.leftBy = leftBy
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
    const roots = this.row().config.checkpoints?.outputs
    const outputs = roots?.length ? await readOutputs(workspace.workspacePath, roots) : null
    if (workspace.kind !== 'git' || !workspace.runGit) {
      return { id: workspaceInput({ session: this.folderInput }, outputs), changedFiles: [] }
    }
    const tree = await this.deps.tools.snapshotTree(workspace)
    if (!tree) {
      return { id: null, changedFiles: [] }
    }
    const id = workspaceInput({ tree: tree.treeId }, outputs)
    const before = known === null ? null : parseWorkspaceInput(known)
    if (before === null || before.tree === null) {
      return { id, changedFiles: [] }
    }
    if (before.outputs !== parseWorkspaceInput(id).outputs) {
      return { id, changedFiles: ['a named output'] }
    }
    const changedFiles = await this.changedFiles(before.tree, tree.treeId, workspace)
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
    const { tree, outputs } = parseWorkspaceInput(input)
    if (tree === null || outputs !== null) {
      const { leftBy } = this
      const untouched = leftBy?.n === iteration.n && leftBy.attempt === iteration.attempt
      if (tree === null || !untouched) {
        return untouched
      }
    }
    const changedFiles =
      iteration.treeAfter === null
        ? null
        : await this.changedFiles(iteration.treeAfter, tree, targets.workspace)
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
