import { hasUncheckedAttempt } from '../../shared/fork-loops/adaptive-decision'
import type { ObjectiveExplanation } from '../../shared/fork-loops/adaptive-observation'
import type { DecideNextInput, LoopAction } from '../../shared/fork-loops/loop-decision-rules'
import type { LoopAttempt } from '../../shared/fork-loops/loop-checkpoint'
import { recoveryVerdict } from '../../shared/fork-loops/loop-checkpoint-judgement'
import type { LoopCheckpoints } from './loop-checkpoints'
import type { LoopCheckpointStore, StoredCheckpoint, WorkspaceState } from './loop-checkpoint-store'
import type { LoopRestores } from './loop-restores'
import type { StoredLoop } from './loop-database'
import type { IterationContext, LoopDriverDeps } from './loop-driver-types'
import { readOutputs } from './loop-output-files'
import type { LoopDecisionProposal } from './loop-owner-decisions'
import { restoreProposalOf } from './loop-restore-decision'
import type { LoopWorkspaceWriters } from './loop-workspace-writers'

/** What a loop's driver needs to keep checkpoints; absent on a host that has nowhere to put them. */
export type LoopCheckpointRecording = {
  checkpoints: LoopCheckpoints
  restores: LoopRestores
  store: Pick<
    LoopCheckpointStore,
    'get' | 'openStep' | 'closeStep' | 'dropStep' | 'addEffect' | 'listRestores'
  >
  writers: LoopWorkspaceWriters
}

type OpenStep = { seq: number; n: number; attempt: number; others: string[] }

export type CheckpointDecision =
  | { kind: 'proceed' }
  | { kind: 'overtaken' }
  | { kind: 'restored' }
  /** With a proposal, the loop's owner is asked about it. */
  | { kind: 'pause'; detail: string; proposal?: LoopDecisionProposal }

function measureOf({ metrics }: StoredCheckpoint): string {
  if (metrics === null) {
    return ''
  }
  return metrics.kind === 'reading'
    ? ` (${metrics.value} ${metrics.unit})`
    : ` (${metrics.passing} of ${metrics.required} required signals)`
}

/**
 * The checkpoint side of one loop's driver. It notes what each iteration started from and who else
 * was about, files the judged state between iterations, and says when the allowance is spent.
 */
export class LoopCheckpointRecorder {
  private step: OpenStep | null = null
  private readonly panes = new Set<string>()
  private lastFiled = ''

  constructor(
    private readonly loopId: string,
    private readonly deps: LoopDriverDeps & { checkpoints: LoopCheckpointRecording }
  ) {}

  /** Call before the agent is sent anything, so a crash from here on leaves an unfinished step. */
  async iterationSending(ctx: IterationContext): Promise<void> {
    const { store, writers } = this.deps.checkpoints
    if (!ctx.loop.config.checkpoints) {
      return
    }
    this.promptNotSent(ctx)
    const before = { tree: ctx.before?.treeId ?? null, outputs: await this.outputsOf(ctx) }
    for (const { paneKey } of [ctx.loop, ...ctx.loop.agentPanes]) {
      if (paneKey) {
        this.panes.add(paneKey)
      }
    }
    // asked now as well, because an agent that closes meanwhile is not listed at the end
    const others = await writers.othersSince(ctx.loop, this.panes, ctx.startedAt)
    this.step = {
      seq: store.openStep(this.loopId, before),
      n: ctx.n,
      attempt: ctx.attempt,
      others
    }
  }

  /** Nothing reached the agent, so the step opened for `ctx` describes no work. */
  promptNotSent(ctx: IterationContext): void {
    if (this.step?.n === ctx.n && this.step.attempt === ctx.attempt) {
      this.deps.checkpoints.store.dropStep(this.loopId, this.step.seq)
      this.step = null
    }
  }

  async iterationEnded(ctx: IterationContext, treeAfter: string | null): Promise<void> {
    const { step } = this
    const workspace = ctx.targets?.workspace
    if (!step || !workspace || step.n !== ctx.n || step.attempt !== ctx.attempt) {
      return
    }
    this.step = null
    const { store, writers } = this.deps.checkpoints
    const tree = treeAfter ?? (await this.deps.tools.snapshotTree(workspace))?.treeId ?? null
    const after: WorkspaceState = { tree, outputs: await this.outputsOf(ctx) }
    const saved = writers.editorSavesSince(workspace.workspacePath, ctx.startedAt)
    const others = [
      ...step.others,
      ...(await writers.othersSince(ctx.loop, this.panes, ctx.startedAt)),
      ...(saved === null ? ['an editor, whose earlier saves are no longer known'] : [])
    ]
    store.closeStep(this.loopId, step.seq, {
      after,
      others: [...new Set(others)],
      saved: saved ?? []
    })
    const head = await workspace
      .runGit?.(['rev-parse', '--verify', '-q', 'HEAD'])
      .then(({ stdout }) => stdout.trim())
      .catch(() => null)
    if (head && ctx.before && head !== ctx.before.headSha) {
      store.addEffect(this.loopId, {
        kind: 'commit',
        description: `HEAD moved from ${ctx.before.headSha ?? 'no commit'} to ${head}`,
        iteration: { n: ctx.n, attempt: ctx.attempt }
      })
    }
  }

  /** Files the state a decision was made about, and decides whether to go back before more work. */
  async afterDecision(args: {
    loop: StoredLoop
    input: DecideNextInput
    action: LoopAction
    explanation: ObjectiveExplanation
    iteration: LoopAttempt | null
    workspaceInput: string | null
    /** Whether the decision still stands: a stop, a pause or an edit may land while files are saved. */
    stands(): boolean
  }): Promise<CheckpointDecision> {
    const { loop, input, action, explanation, iteration, workspaceInput } = args
    const { checkpoints, restores } = this.deps.checkpoints
    const policy = loop.config.checkpoints
    const { scope } = explanation
    if (!policy || scope === null || action.kind === 'observe') {
      return { kind: 'proceed' }
    }
    const protectedPathHits = input.history
      .filter(({ n }) => n > loop.reviewedHitsThrough)
      .flatMap((record) => record.protectedPathHits)
    const state = {
      scope,
      iteration,
      input: workspaceInput,
      explanation,
      observations: (input.adaptive?.observations ?? []).filter(({ seq }) =>
        explanation.evidence.includes(seq)
      ),
      protectedPathHits,
      uncheckedAttempt: hasUncheckedAttempt(input)
    }
    const filed = JSON.stringify([
      loop.objective?.revision,
      loop.restoreEpoch,
      scope,
      iteration,
      workspaceInput,
      explanation.evidence,
      protectedPathHits,
      state.uncheckedAttempt
    ])
    // a waiting loop decides every second about the same state
    if (filed !== this.lastFiled) {
      await checkpoints.record(loop, state)
      this.lastFiled = filed
    }
    if (!args.stands()) {
      return { kind: 'overtaken' }
    }
    if (action.kind !== 'start-iteration') {
      return { kind: 'proceed' }
    }
    const peers = checkpoints.peers(loop, scope)
    const verdict = recoveryVerdict(policy, peers, loop.exploredThrough)
    if (!verdict) {
      return { kind: 'proceed' }
    }
    if (verdict.kind === 'not-reproduced') {
      const [restored, latest] = [peers.find(({ seq }) => seq === verdict.checkpoint), peers.at(-1)]
      // files left out of the restore can explain a worse result, so only an exact copy is judged
      if (!restored || !latest || !(await checkpoints.sameFiles(loop, restored, latest))) {
        return { kind: 'proceed' }
      }
      checkpoints.withdraw(this.loopId, verdict.checkpoint, 'its result was not reproduced')
      return {
        kind: 'pause',
        detail: `checkpoint ${verdict.checkpoint} was restored, but its result was not reproduced; it no longer counts as the best`
      }
    }
    const best = peers.find(({ seq }) => seq === verdict.to)
    if (!best) {
      return { kind: 'proceed' }
    }
    const named = `checkpoint ${best.seq}${measureOf(best)}`
    const worse = `${verdict.worseIterations} iteration(s) ended worse than ${named}`
    const recovery = await checkpoints.recoveryOf(loop, best)
    if (recovery.state === 'none') {
      return {
        kind: 'pause',
        detail: `${worse}, which cannot be restored: ${recovery.reasons.join('; ')}`
      }
    }
    // going back by itself could undo the result the owner chose
    const mayGoBack = (): boolean => !checkpoints.hasChoice(this.loopId)
    if (policy.recovery === 'ask' || !mayGoBack()) {
      const preview =
        this.deps.propose &&
        (await restores.preview(loop, best.seq).catch((error: unknown) => {
          console.warn('[loops] could not preview a restore to ask about:', error)
        }))
      const proposal =
        preview && restoreProposalOf({ loop, preview, checkpoint: named, reason: worse, iteration })
      if (proposal) {
        return { kind: 'pause', detail: worse, proposal }
      }
      return { kind: 'pause', detail: `${worse}; restore it, or resume to keep the current files` }
    }
    const stands = (): boolean => args.stands() && mayGoBack()
    const restore = await restores.restore(this.loopId, {
      trigger: 'automatic',
      stands,
      reference: checkpoints.referenceTo(loop, best)
    })
    if (restore.state !== 'applied' && !stands()) {
      return { kind: 'overtaken' }
    }
    return restore.state === 'applied'
      ? { kind: 'restored' }
      : {
          kind: 'pause',
          detail: `${worse}, but nothing was restored: ${restore.reason ?? restore.state}`
        }
  }

  restoredAfter(iteration: LoopAttempt | null): boolean {
    return this.deps.checkpoints.store
      .listRestores(this.loopId)
      .some(
        ({ state, iteration: last }) =>
          state === 'applied' && last?.n === iteration?.n && last?.attempt === iteration?.attempt
      )
  }

  /** Tells a worker its files moved under it; its own notes and memory may say otherwise. */
  workerNote(iteration: LoopAttempt | null): string[] {
    const last = this.deps.checkpoints.store.listRestores(this.loopId).at(-1)
    return last?.state === 'applied' && last.iteration?.n === iteration?.n
      ? [
          `Quirky restored files of checkpoint ${last.checkpoint} after the last iteration. Read them again before relying on earlier notes.`
        ]
      : []
  }

  private async outputsOf(ctx: IterationContext): Promise<WorkspaceState['outputs']> {
    const roots = ctx.loop.config.checkpoints?.outputs
    return roots?.length && ctx.targets
      ? readOutputs(ctx.targets.workspace.workspacePath, roots)
      : null
  }
}
