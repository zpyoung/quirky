import { randomUUID } from 'node:crypto'
import { decideAdaptive, outcomeOf } from '../../shared/fork-loops/adaptive-decision'
import { decisionBasis } from '../../shared/fork-loops/adaptive-decision-record'
import {
  evidenceScopeOf,
  LOOP_EVIDENCE_SCOPE,
  settledIterationsOf
} from '../../shared/fork-loops/adaptive-evidence-groups'
import type {
  LoopObservation,
  NewLoopObservation,
  ObjectiveExplanation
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
import { hasFullStallWindow } from '../../shared/fork-loops/loop-stall-window'
import type { IterationEvidence } from '../../shared/fork-loops/loop-types'
import { structuralValuesEqual } from '../../shared/structural-value-equality'
import { CRITIC_SIGNAL_ID } from '../../shared/fork-loops/loop-critic-hold'
import { workingLoop } from './loop-agent-sessions'
import { directedStep, racedStep, type LoopStep } from './loop-between-iterations'
import type { StoredIteration, StoredLoop } from './loop-database'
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
  /** Advice to stop that nothing has answered yet; the referee gives it only once. */
  private adviceToStop: { detail: string; configRevision: number } | null = null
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
    this.agentReplaced()
    this.workspaceMayHaveChanged(this.recorder?.restoredAfter(reviewed) ? null : reviewed)
  }

  /** Another agent works now: the last limit was its predecessor's, and so was the advice. */
  agentReplaced(): void {
    this.usageLimit = null
    this.adviceToStop = null
  }

  /** A race replaced the loop's files, so nothing measured or advised about the old ones holds. */
  filesReplaced(): void {
    this.adviceToStop = null
    this.workspaceMayHaveChanged(null)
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
    this.adviceToStop = null
    this.workspaceMayHaveChanged({ n: ctx.n, attempt: ctx.attempt })
    await this.recorder?.iterationEnded(ctx, end)
  }

  /** Decides, and files and publishes the explanation when it differs from the last one. */
  async decide(readInput: () => DecideNextInput): Promise<LoopStep> {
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
    const { agents, agentServices } = this.deps
    const gate = agentServices?.standings.gate(loop, this.input)
    const input = {
      ...base,
      // a watch can act days after its last iteration, when the limit that one ended under is history
      latest: base.latest && { ...base.latest, usageLimit: this.usageLimitAt(base.now, loop) },
      adaptive: {
        objective: loop.objective,
        observations: this.observations(),
        currentInput: this.input,
        attemptsSince: this.attemptsSince,
        reviewedHitsThrough: loop.reviewedHitsThrough,
        ...(gate ? { agents: gate } : {})
      }
    }
    const raceTurns = this.deps.raceTurns?.concerns(loop) ? this.deps.raceTurns : undefined
    const decided = decideAdaptive(input, adaptive)
    const hold = raceTurns?.holdBefore({ loop, input, action: decided.action })
    const action = hold ?? decided.action
    const explanation = hold ? { ...decided.explanation, ...outcomeOf(hold) } : decided.explanation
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
    // asked also when the plan is gone, because its last agent may still hold the work
    const director = agents?.working(this.loopId) ? agentServices?.director : undefined
    const claims = action.kind === 'observe' && action.claim !== undefined
    const isAsked =
      action.kind === 'observe'
        ? claims && director !== undefined
        : Boolean(recorder || referee || director || raceTurns)
    if (!isAsked) {
      return action
    }
    const stands = (): boolean =>
      structuralValuesEqual(readInput().hold, base.hold) && this.row().updatedAt === loop.updatedAt
    // a stall that may be raced is raced before the plan's steps
    const instead = async (
      due: LoopAction,
      explained: ObjectiveExplanation,
      isCurrent: () => boolean
    ): Promise<LoopStep | 'again' | 'overtaken' | null> => {
      const raced =
        raceTurns &&
        (await racedStep(raceTurns, { loop: this.row(), input, action: due }, explained, file))
      if (raced) {
        return raced
      }
      if (!director) {
        return null
      }
      return isCurrent()
        ? directedStep(
            director,
            { loop: this.row(), action: due, explanation: explained, stands: isCurrent },
            file
          )
        : 'overtaken'
    }
    let checked: CheckpointDecision = (await recorder?.afterDecision({
      loop: this.row(),
      input,
      action,
      explanation,
      iteration: this.lastAttempt(explanation.scope ?? LOOP_EVIDENCE_SCOPE),
      workspaceInput: this.input,
      stands
    })) ?? { kind: 'proceed' }
    if ((director || raceTurns) && checked.kind === 'proceed') {
      const step = stands() ? await instead(action, explanation, stands) : 'overtaken'
      if (step) {
        return step === 'again' || step === 'overtaken' ? this.decide(readInput) : step
      }
    }
    if (referee && checked.kind === 'proceed' && stands()) {
      const { adviceToStop } = this
      const advised =
        adviceToStop?.configRevision === loop.revisions.config && action.kind === 'start-iteration'
          ? { kind: 'escalate' as const, detail: adviceToStop.detail }
          : await referee.afterDecision({ loop, input, action, explanation, stands })
      if (advised.kind === 'wait') {
        return { kind: 'wait', until: advised.until, reason: 'pacing' }
      }
      // a step of the plan answers the advice until it had its time to show something
      if (advised.kind === 'escalate' && hasFullStallWindow(gate?.settledInWindow)) {
        const { detail } = advised
        const reason = 'no-progress'
        const stalled: ObjectiveExplanation = {
          ...explanation,
          outcome: 'best-effort',
          reason,
          detail
        }
        const { userPaused, stopRequested } = base.hold
        const { updatedAt } = this.row()
        // someone typing changes nothing about the advice, which the referee would not repeat
        const step = await instead({ kind: 'pause', reason, detail }, stalled, () => {
          const { hold } = readInput()
          return (
            hold.userPaused === userPaused &&
            hold.stopRequested === stopRequested &&
            this.row().updatedAt === updatedAt
          )
        })
        const isDeciding = step === 'again' || step === 'overtaken'
        // a step that is still to be taken may fail, and one that was overtaken answers nothing
        const mayBeNeeded =
          step === 'overtaken' ||
          (!isDeciding && (step?.kind === 'change-worker' || step?.kind === 'race'))
        this.adviceToStop = mayBeNeeded ? { detail, configRevision: loop.revisions.config } : null
        if (step) {
          return isDeciding ? this.decide(readInput) : step
        }
        file(stalled)
        return { kind: 'pause', reason, detail }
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
    if (action.signals.includes(CRITIC_SIGNAL_ID)) {
      const reviewed = await this.deps.agentServices?.critic.run({
        loop,
        scope,
        reason: action.reason,
        input: before.id,
        targets,
        signal,
        readInput: async () => (await this.readInput(targets, before.id)).id
      })
      if (reviewed) {
        this.recorded = null
        this.input = reviewed.input
        if (!reviewed.isFiled) {
          this.workspaceMayHaveChanged(null)
        }
      }
      return
    }
    const verifies = this.deps.verifies?.(this.loopId)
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
      meter: this.deps.meterFor?.({
        loopId: this.loopId,
        reason: action.reason,
        ...(verifies === undefined ? {} : { verifies })
      }),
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
    const loop = this.row()
    const { adaptive } = loop.config
    const last = this.deps.store.listDecisions(this.loopId, 1).at(-1)
    if (!adaptive || !last) {
      return { goal: [], failures: [], restored: [], input: null }
    }
    const { explanation } = last
    const cited = this.observations().filter(({ seq }) => explanation.evidence.includes(seq))
    return {
      goal: [
        ...describeObjectiveGoal(adaptive, explanation, cited),
        ...(this.deps.agentServices?.standings.promptLines(loop) ?? [])
      ],
      failures: describeObjectiveFailures(adaptive, explanation, cited),
      restored: this.recorder?.workerNote(this.lastAttempt(LOOP_EVIDENCE_SCOPE)) ?? [],
      input: this.input ?? null
    }
  }

  /** The limit in force at `now`; one that has just reset holds until the grace a wait gives it ends. */
  private usageLimitAt(now: number, loop: StoredLoop): IterationEvidence['usageLimit'] {
    const read = this.deps.tools.readUsageLimit(workingLoop(loop, this.deps.agents).agent)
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
