import {
  createHandoff,
  resolveHandoffPolicy,
  type HandoffEffect,
  type HandoffItem,
  type HandoffManifest,
  type HandoffResolution
} from '../../packages/plugin-sdk/handoff'
import {
  attemptName,
  staleReferenceReason,
  type LoopAttempt
} from '../../shared/fork-loops/loop-checkpoint'
import type { ProgressVerdict } from '../../shared/fork-loops/adaptive-observation'
import { exactCopyNumber, type LoopHandoffConfig } from '../../shared/fork-loops/loop-handoff'
import { loopHandoffRule } from '../../shared/fork-loops/loop-handoff-rule'
import { knownProgress } from '../../shared/fork-loops/loop-known-progress'
import { errorMessage, resolvePane } from './loop-agent-session'
import { loopAllowance } from './loop-allowance'
import { sha256Of } from './loop-artifact-store'
import type { QueueItem, SteerNote, StoredIteration } from './loop-database'
import type { IterationContext, LoopDriverDeps, PaneRef } from './loop-driver-types'
import {
  codePathItems,
  gatherLoopHandoffItems,
  loopInstructionItems,
  steeringItems
} from './loop-handoff-items'
import type { LoopHandoffRecord } from './loop-handoff-records'
import { isLoopFile } from './loop-iteration-evidence'
import type { LoopObjectiveRunner } from './loop-objective-runner'
import { parseWorkspaceInput, workspaceInput } from './loop-workspace-input'

const ATTEMPTS_NAMED = 64
const EFFECTS_NAMED = 20
const EFFECT_TEXT_LIMIT = 500

/** What the agent session in the loop's pane has already been given by this driver. */
export type LoopSessionUse = {
  /** Just launched, and its composer has not been seen yet. */
  starting: boolean
  used: boolean
  preambleSent: boolean
  /** This driver saw the pane start and nothing was sent to it since. */
  untouched: boolean
  /** The last attempt that ended while this driver watched the workspace. */
  settledHere: string | null
}

export const LAUNCHED_SESSION = {
  starting: true,
  used: false,
  preambleSent: false,
  untouched: true
} satisfies Partial<LoopSessionUse>

export type HandoffHeld = { held: string }

function isSameAttempt(a: LoopAttempt, b: LoopAttempt): boolean {
  return a.n === b.n && a.attempt === b.attempt
}

function wasPrompted(row: StoredIteration, records: readonly LoopHandoffRecord[]): boolean {
  const record = records.find((entry) => isSameAttempt(entry, row))
  return record ? record.state === 'sending' || record.state === 'sent' : row.promptSent !== ''
}

/**
 * One attempt's replacement: decides what its worker inherits, and saves each step of the start
 * before taking it, so an exit part-way leaves a session to reuse or to replace, never two.
 */
export class LoopIterationHandoff {
  private readonly records: LoopHandoffRecord[]
  /** Earlier attempts whose worker may have acted, oldest first. */
  private readonly prompted: StoredIteration[]
  private readonly earlier: StoredIteration[]
  private resolution: HandoffResolution = {
    status: 'paused',
    reason: 'not_prepared',
    subject: null
  }
  private items: HandoffItem[] = []
  private input: string | null = null
  private record: LoopHandoffRecord | null = null

  constructor(
    private readonly deps: LoopDriverDeps,
    private readonly ctx: IterationContext,
    private readonly config: LoopHandoffConfig,
    private readonly item: QueueItem | null,
    private readonly session: LoopSessionUse,
    private readonly objective: Pick<LoopObjectiveRunner, 'objectiveStatus'>
  ) {
    this.records = deps.handoffs.records.list(ctx.loop.id)
    this.earlier = deps.store.listIterations(ctx.loop.id).filter((row) => !isSameAttempt(row, ctx))
    this.prompted = this.earlier.filter((row) => wasPrompted(row, this.records))
  }

  /** Decides on the session before one is started. `held` means none may be. */
  async prepare(
    pane: PaneRef | null,
    isRetry: boolean
  ): Promise<{ relaunch: boolean } | HandoffHeld> {
    const { deps, ctx, config, prompted } = this
    const open = await this.closeReplacedSession()
    if (open) {
      return open
    }
    const last = prompted.at(-1)
    const { runtime } = deps
    const live = pane !== null && runtime.getPtyLivenessVerdict?.(pane.ptyId)?.status !== 'exited'
    const failed = isRetry || this.failedToStart()
    const unused = live && !failed && this.isUnused(last)
    this.resolution = resolveHandoffPolicy({
      requested: config.policy,
      session: !last ? 'none' : !live || unused || failed ? 'lost' : 'eligible',
      host: {
        freshSession:
          typeof (ctx.loop.detached ? runtime.createTerminal : runtime.launchAgentTerminal) ===
          'function',
        continueSession: true,
        // a new session opens in the same folder, and no provider reports what it remembers
        workspace: 'shared',
        memory: 'unverified'
      },
      rule: loopHandoffRule({
        attempts: prompted,
        queueClaim:
          deps.store.listIterations(ctx.loop.id).find((row) => isSameAttempt(row, ctx))
            ?.queueClaim ?? null,
        progress: last ? this.progressAfter(last) : null
      }),
      recommendation: deps.handoffs.advice?.(ctx.loop.id) ?? null
    })
    this.releaseUnsettledNotes()
    ctx.before = ctx.targets ? await deps.tools.snapshotTree(ctx.targets.workspace) : null
    await this.refresh()
    const handoff = this.compose([])
    if ('held' in handoff) {
      return handoff
    }
    const { manifest } = handoff
    const relaunch = manifest.policy.effective !== 'continue' && !unused
    this.save({
      n: ctx.n,
      attempt: ctx.attempt,
      state: unused ? 'launched' : 'prepared',
      manifest,
      paneKey: relaunch ? null : ctx.loop.paneKey,
      unclosedPaneKey: null,
      steerNoteIds: []
    })
    return { relaunch }
  }

  /** Call with the new session's pane saved on the loop and nothing sent to it yet. */
  launched(
    paneKey: string,
    replaced: string | null,
    closeError: string | null
  ): HandoffHeld | null {
    this.update({
      state: 'launched',
      paneKey,
      unclosedPaneKey: closeError === null ? null : replaced
    })
    return closeError === null ? null : heldBy(closeError)
  }

  /** Reads everything again, because files, grants and checkpoints may change while a start waits. */
  async refresh(): Promise<void> {
    const { ctx, prompted, deps } = this
    const objective = this.objective.objectiveStatus()
    this.input = this.inputNow(objective.input)
    const settled = prompted.findLast((row) => row.endReason === 'settled')
    this.items = await gatherLoopHandoffItems({
      ctx,
      item: this.item,
      config: this.config,
      objective: { ...objective, input: await this.currentIfSame(objective.input) },
      check: {
        outcome: settled?.check ?? null,
        input:
          settled && ctx.loop.workspaceKind === 'git'
            ? await this.currentIfSame(
                settled.treeAfter && workspaceInput({ tree: settled.treeAfter }, null)
              )
            : settled
              ? `session:${attemptName(settled)}`
              : null
      },
      readResource: async (ref) =>
        (await deps.handoffs.readResource?.(ref, {
          loopId: ctx.loop.id,
          worktreeId: ctx.loop.worktreeId,
          agent: ctx.loop.agent
        })) ?? null
    })
  }

  /** The prompt with the user's notes for this attempt, filed as part of what it inherits. */
  compose(
    notes: readonly SteerNote[],
    codePaths?: string
  ): { manifest: HandoffManifest; text: string } | HandoffHeld {
    const handoff = this.create(notes, codePaths)
    if (handoff.status === 'paused') {
      const ids = notes.map(({ id }) => id)
      this.deps.handoffs.records.releaseSteerNotes(this.ctx.loop.id, ids)
      return this.explain(handoff)
    }
    if (this.record) {
      this.update({ manifest: handoff.manifest, steerNoteIds: notes.map(({ id }) => id) })
    }
    return handoff
  }

  sending(): void {
    this.update({ state: 'sending' })
  }

  sent(): void {
    this.update({ state: 'sent' })
  }

  /** Nothing was written, so the notes wait for the next try and the session is still unused. */
  notSent(): void {
    this.releaseNotes()
    this.update({
      state: this.record?.manifest.policy.effective === 'continue' ? 'prepared' : 'launched',
      steerNoteIds: []
    })
  }

  /** Returns this attempt's notes at once, because the next one may run without a handoff policy. */
  releaseNotes(): void {
    this.deps.handoffs.records.releaseSteerNotes(this.ctx.loop.id, this.record?.steerNoteIds ?? [])
  }

  private save(record: LoopHandoffRecord): void {
    this.record = record
    this.deps.handoffs.records.save(this.ctx.loop.id, record)
  }

  private update(patch: Partial<LoopHandoffRecord>): void {
    if (!this.record) {
      throw new Error('This handoff was not prepared')
    }
    this.save({ ...this.record, ...patch })
  }

  private progressAfter(last: StoredIteration): ProgressVerdict | null {
    const { loop } = this.ctx
    const { adaptive } = loop.config
    if (adaptive === undefined) {
      return null
    }
    const compared = this.deps.checkpoints?.checkpoints.comparedProgress(loop)
    if (compared) {
      return compared.after(last)
    }
    const { progress = null, unmet = [] } =
      this.deps.store.listDecisions(loop.id, 1).at(-1)?.explanation ?? {}
    return progress && knownProgress(adaptive.objective.kind, progress, unmet)
  }

  /** Earlier attempts at this iteration never settled, so a new session still needs their notes. */
  private releaseUnsettledNotes(): void {
    const { ctx, deps, resolution } = this
    const continues = resolution.status === 'ready' && resolution.effective === 'continue'
    for (const { n, state, paneKey, steerNoteIds } of this.records) {
      const hasThem = continues && state === 'sent' && paneKey === ctx.loop.paneKey
      if (n === ctx.n && !hasThem) {
        deps.handoffs.records.releaseSteerNotes(ctx.loop.id, steerNoteIds)
      }
    }
  }

  /** A replaced session that could not be closed may still be working, so nothing starts beside it. */
  private async closeReplacedSession(): Promise<HandoffHeld | null> {
    const paneKey = this.records.at(-1)?.unclosedPaneKey ?? null
    const pane = resolvePane(this.deps.runtime, paneKey)
    if (!pane || !this.deps.runtime.closeTerminalTab) {
      return pane ? heldBy('the replaced session is still open; close its tab') : null
    }
    try {
      await this.deps.runtime.closeTerminalTab(pane.handle)
      return null
    } catch (error) {
      return resolvePane(this.deps.runtime, paneKey)
        ? heldBy(`the replaced session is still open: ${errorMessage(error)}`)
        : null
    }
  }

  /** How the pane's session started, unless a later attempt, maybe one without a policy, used it. */
  private paneRecord(): LoopHandoffRecord | undefined {
    const { paneKey } = this.ctx.loop
    const record = this.records.findLast((entry) => entry.paneKey === paneKey)
    const last = this.prompted.at(-1)
    return record &&
      last &&
      (last.n > record.n || (last.n === record.n && last.attempt > record.attempt))
      ? undefined
      : record
  }

  /** An attempt crashed before this pane took its prompt, so the next one there would too. */
  private failedToStart(): boolean {
    const record = this.paneRecord()
    return (
      record !== undefined &&
      record.state !== 'sent' &&
      this.earlier.some((row) => isSameAttempt(row, record) && row.endReason === 'crashed')
    )
  }

  private isUnused(last: StoredIteration | undefined): boolean {
    return (
      !this.session.used &&
      (this.session.untouched || !last || this.paneRecord()?.state === 'launched')
    )
  }

  private inputNow(measured: string | null): string | null {
    const { before, loop } = this.ctx
    if (loop.workspaceKind === 'git') {
      return before && workspaceInput({ tree: before.treeId }, null)
    }
    // a folder has no identity of its own; its state counts as known only while this driver watched
    if (loop.config.adaptive) {
      return measured
    }
    const { settledHere } = this.session
    return settledHere && `session:${settledHere}`
  }

  /** `measured` in terms of the files as they are now, the loop's own notes and log aside. */
  private async currentIfSame(measured: string | null): Promise<string | null> {
    const { before, targets } = this.ctx
    const tree = measured && parseWorkspaceInput(measured).tree
    if (!tree || !before || !targets || tree === before.treeId) {
      return tree && before && tree === before.treeId ? this.input : measured
    }
    const diff = await this.deps.tools.diffTrees(
      { treeId: tree, headSha: null },
      before,
      targets.workspace
    )
    return diff && diff.files.every(isLoopFile) ? this.input : measured
  }

  private create(notes: readonly SteerNote[], codePaths?: string) {
    const { ctx, prompted, resolution } = this
    const { loop } = ctx
    const effective = resolution.status === 'ready' ? resolution.effective : null
    const continues = effective === 'continue'
    const previousAttempts = prompted.slice(-ATTEMPTS_NAMED).map(attemptName)
    return createHandoff({
      id: `${loop.id}:${attemptName(ctx)}`,
      start: 'new-attempt',
      resolution,
      input: this.input,
      checkpoint: this.checkpoint(),
      parentAttempt: previousAttempts.at(-1) ?? null,
      previousAttempts,
      items: [
        ...loopInstructionItems(ctx, {
          preamble: !continues || !this.session.preambleSent,
          keepsNotes: continues || effective === 'handoff'
        }),
        ...this.items,
        ...steeringItems(notes),
        ...codePathItems(codePaths)
      ],
      authority: {
        permissions: [
          `agent:${loop.agent}`,
          `launch-options:${sha256Of(JSON.stringify(loop.launchOverrides)).slice(0, 16)}`
        ],
        approvals: loop.objective ? [`objective:${loop.objective.revision}`] : [],
        authors: previousAttempts
      },
      allowance: loopAllowance(loop, ctx.n),
      effects: this.effects()
    })
  }

  private checkpoint() {
    const { checkpoint } = this.config
    if (!checkpoint) {
      return null
    }
    return {
      owner: 'loop',
      id: String(checkpoint.checkpoint),
      digest: sha256Of(JSON.stringify(checkpoint)),
      problem: this.staleCheckpoint() === null ? null : 'checkpoint_not_current'
    }
  }

  private staleCheckpoint(): string | null {
    const { checkpoint } = this.config
    const { checkpoints } = this.deps
    if (!checkpoint) {
      return null
    }
    const loop = this.deps.store.getLoop(this.ctx.loop.id)
    const stored = loop && checkpoints?.store.get(loop.id, checkpoint.checkpoint)
    return staleReferenceReason(
      checkpoint,
      checkpoints && loop && stored
        ? {
            reference: checkpoints.checkpoints.referenceTo(loop, stored),
            withdrawnReason: stored.withdrawnReason
          }
        : null
    )
  }

  /** An attempt that ended without a result may have acted on the outside before it did. */
  private effects(): HandoffEffect[] {
    const { ctx, deps, prompted } = this
    const unfinished = prompted.slice(
      prompted.findLastIndex((row) => row.endReason === 'settled') + 1
    )
    return [
      ...unfinished.map((row) => ({
        operation: `attempt-${attemptName(row)}`,
        owner: 'loop',
        state: 'unresolved' as const,
        receipt: null,
        description: `iteration ${row.n} was cut off; whatever it did outside the files is unknown`
      })),
      ...(deps.handoffs.unresolvedEffects?.(ctx.loop.id) ?? []),
      ...(deps.checkpoints?.store.listEffects(ctx.loop.id) ?? [])
        .filter(({ kind }) => kind === 'reported')
        .slice(-EFFECTS_NAMED)
        .map(({ seq, description }) => ({
          operation: `effect-${seq}`,
          owner: 'loop',
          state: 'applied' as const,
          receipt: null,
          description: description.replace(/\s+/g, ' ').trim().slice(0, EFFECT_TEXT_LIMIT)
        }))
    ]
  }

  private explain({ reason, subject }: { reason: string; subject: string | null }): HandoffHeld {
    if (reason === 'checkpoint_not_current') {
      return heldBy(`checkpoint ${subject}: ${this.staleCheckpoint() ?? reason}`)
    }
    if (reason === 'allowance_unknown') {
      return heldBy(`the loop has a limit on ${subject}, and what it spent so far is unknown`)
    }
    const copy = exactCopyNumber(subject)
    if (copy !== null) {
      return heldBy(copyProblem(reason, `exact copy ${copy}`))
    }
    const label = this.items.find(({ id }) => id === subject)?.label ?? subject
    return heldBy(`${reason.replaceAll('_', ' ')}${label ? ` (${label})` : ''}`)
  }
}

function copyProblem(reason: string, copy: string): string {
  switch (reason) {
    case 'required_grant_withdrawn':
      return `${copy} is no longer allowed`
    case 'required_grant_unknown':
      return `Quirky couldn't confirm that ${copy} is allowed`
    case 'required_expired':
      return `${copy} has expired`
    case 'required_deleted':
      return `${copy} was deleted`
    case 'required_content_changed':
      return `${copy} doesn't match what was approved`
    case 'required_content_unavailable':
      return `${copy} isn't available`
    default:
      return `${reason.replaceAll('_', ' ')} (${copy})`
  }
}

function heldBy(why: string): HandoffHeld {
  return { held: `no new session was given the task: ${why}` }
}
