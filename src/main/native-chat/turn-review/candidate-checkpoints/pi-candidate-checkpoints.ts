// Pi-Bolt candidate checkpoints on one host: pinning a chat workspace state per objective
// revision, showing what taking it back would lose, and taking it back inside the same restore
// fence the loop recovery (FAB-18) and turn undo (FAB-44) use. Restoring writes files only: it
// appends nothing to the chat, rewords no message, and hands no budget back. A candidate becomes
// the best verified one only from evidence bound to its exact pinned tree, never from a claim.

import { realpath } from 'node:fs/promises'
import { piCandidateObjectiveRevision } from '../../../../shared/pi-candidate-checkpoint'
import type {
  PiCandidateList,
  PiCandidateObjectiveSetResult,
  PiCandidateObjectiveState,
  PiCandidatePreview,
  PiCandidateRecordResult,
  PiCandidateRefusal,
  PiCandidateRestoreResult,
  PiCandidateVerification
} from '../../../../shared/pi-candidate-checkpoint'
import type { UnsavedTextGateway } from '../../../../shared/turn-changes-review'
import type { EditVersions } from '../../../pi/harness-bridge/edit-versions'
import type { StructuredAgentSessionLogger } from '../../agent-session-wire/structured-agent-session-logger'
import { sourceRootIdentity } from '../../../plugins/plugin-source-capture'
import {
  resultOfRestore,
  type CandidateKey,
  type PiCandidateCheckpointRecords,
  type StoredCandidate
} from './pi-candidate-checkpoint-records'
import {
  holdCandidateTree,
  releaseCandidateTrees,
  snapshotWorkspaceTree,
  type HeldCandidateTree
} from './pi-candidate-checkpoint-tree'
import {
  candidateObjectiveState,
  currentCandidateInput,
  currentCandidateObjectiveRevision,
  retainCandidateTrees,
  setCandidateObjective
} from './pi-candidate-objective-authority'
import {
  planCandidateRestore,
  previewCandidateRestore,
  readyCandidateRestore,
  selectPlannedRestoreFiles,
  type ShownCandidatePreview
} from './pi-candidate-restore-plan'
import {
  applyCandidateRestore,
  candidateRestoreAnswer,
  settleInterruptedCandidateRestores,
  type CandidateRestoreDeps,
  type CandidateSettleDeps
} from './pi-candidate-restore-transaction'
import {
  candidateListOf,
  candidateRolesOf,
  candidateRecoveryOf,
  candidateReferenceOf,
  candidateViewOf
} from './pi-candidate-views'

export type CandidateWorkspace = {
  id: string
  /** The folder the chat's agent runs in. */
  folder: string
}

type CandidateDeps = {
  records: PiCandidateCheckpointRecords
  versions: Pick<EditVersions, 'latestPosition' | 'provenChangesSince'>
  workspace(sessionId: string): Promise<CandidateWorkspace | null>
  /** Without a way to ask the windows, restoring could lose what one of them holds. */
  gateway(): Pick<UnsavedTextGateway, 'collect'> | undefined
  /** The one guard every file restore on this host takes. */
  fence<T>(sessionId: string, folder: string, task: () => Promise<T>): Promise<T>
  /** Owes the agent a word on files a restore changed, or left changed. Stores a note only. */
  owe(sessionId: string, operationId: string, paths: readonly string[]): void
  logger: Pick<StructuredAgentSessionLogger, 'warn'>
  now?: () => number
  /** Resolves host proof that `input` passed under `objectiveRevision`, or null. The proof is
   *  scoped to that objective: evidence resolved for an earlier objective must not promote a
   *  candidate of this one. Absent or null never promotes. */
  proofFor?(
    sessionId: string,
    args: { input: string; objectiveRevision: string }
  ): Promise<PiCandidateVerification | null>
  /** Paths a restore must never touch, whatever the preview said. */
  protectedPaths?: readonly string[]
}

const refused = (reason: PiCandidateRefusal): { ok: false; reason: PiCandidateRefusal } => ({
  ok: false,
  reason
})

/** Whether host evidence may promote this candidate: passed, measured on its exact tree, and
 *  first observed no earlier than its objective began, so validation gathered under an earlier
 *  objective cannot be inherited here however identical the tree still is. Evidence genuinely
 *  gathered under this same objective needs no relation to when the candidate was pinned. */
function promotable(
  candidate: StoredCandidate,
  verification: PiCandidateVerification,
  objectiveStartedAt: number
): boolean {
  return (
    candidate.input !== null &&
    candidate.releasedAt === null &&
    verification.status === 'passed' &&
    verification.ref.trim() !== '' &&
    verification.input === candidate.input &&
    verification.at >= objectiveStartedAt
  )
}

export class PiCandidateCheckpoints {
  private readonly previews = new Map<string, ShownCandidatePreview>()
  /** Restores this process is writing, which only look interrupted. */
  private readonly writing = new Set<number>()
  private settling: Promise<void> = Promise.resolve()

  constructor(private readonly deps: CandidateDeps) {}

  /** Every candidate and restore of one objective revision, oldest first. */
  async list(sessionId: string, objectiveRevision: string): Promise<PiCandidateList> {
    await this.settleInterrupted()
    const workspace = await this.deps.workspace(sessionId).catch(() => null)
    if (!workspace) {
      return { candidates: [], restores: [], epoch: 0 }
    }
    return candidateListOf({
      records: this.deps.records,
      sessionId,
      workspaceId: workspace.id,
      objectiveRevision
    })
  }

  /** The host's objective state for one chat, or null when the chat is not on this host. */
  async objectiveState(sessionId: string): Promise<PiCandidateObjectiveState | null> {
    const workspace = await this.deps.workspace(sessionId).catch(() => null)
    if (!workspace) {
      return null
    }
    return candidateObjectiveState(this.deps.records, sessionId, workspace.id)
  }

  /** Sets or advances the chat's objective on the owner's explicit choice; see
   *  `setCandidateObjective` in pi-candidate-objective-authority. */
  async setObjective(
    sessionId: string,
    args: {
      expectedCurrent: string | null
      label?: string | null
      allowedPaths?: readonly string[] | null
    }
  ): Promise<PiCandidateObjectiveSetResult> {
    const workspace = await this.deps.workspace(sessionId).catch(() => null)
    if (!workspace) {
      return refused('gone')
    }
    const folder = await realpath(workspace.folder).catch(() => null)
    if (!folder) {
      return refused('gone')
    }
    // Advancement takes the same fence every restore writes under, so an advance can never
    // land between a restore's checks and its writes.
    return this.deps.fence(sessionId, folder, async () =>
      setCandidateObjective(this.deps.records, sessionId, workspace.id, args)
    )
  }

  /**
   * Pins the workspace as it stands now, for one objective revision. The same tree pinned twice
   * in a row is one candidate. Recording never promotes: only `promote`, on host-resolved proof,
   * makes a candidate the best verified one.
   */
  async record(
    sessionId: string,
    args: { objectiveRevision: string; restoredFrom?: number | null }
  ): Promise<PiCandidateRecordResult> {
    const workspace = await this.deps.workspace(sessionId).catch(() => null)
    if (!workspace || !this.deps.records.canWrite()) {
      return refused('unavailable')
    }
    const folder = await realpath(workspace.folder).catch(() => null)
    if (!folder) {
      return refused('gone')
    }
    const key: CandidateKey = {
      sessionId,
      workspaceId: workspace.id,
      objectiveRevision: args.objectiveRevision
    }
    if (
      args.objectiveRevision !==
      currentCandidateObjectiveRevision(this.deps.records, sessionId, workspace.id)
    ) {
      return refused('stale-objective')
    }
    const tree = await snapshotWorkspaceTree(folder)
    if (tree) {
      const rows = this.deps.records.listCandidates(key)
      const latest = rows.at(-1)
      if (latest && latest.input === tree && latest.releasedAt === null) {
        if (
          args.objectiveRevision !==
          currentCandidateObjectiveRevision(this.deps.records, sessionId, workspace.id)
        ) {
          return refused('stale-objective')
        }
        return {
          ok: true,
          candidate: await candidateViewOf(this.deps.records, latest, candidateRolesOf(rows))
        }
      }
    }
    const identity = await sourceRootIdentity(folder).catch(() => '')
    let held: HeldCandidateTree | null = null
    if (tree) {
      held = await holdCandidateTree(folder, sessionId, tree).catch(() => null)
      if (!held) {
        return refused('unavailable')
      }
    }
    const fields = {
      sessionId,
      workspaceId: workspace.id,
      objectiveRevision: args.objectiveRevision,
      folder,
      rootIdentity: identity,
      input: held?.id ?? null,
      heldRef: held?.ref ?? null,
      gitCommonDir: held?.gitCommonDir ?? null,
      editPosition: this.deps.versions.latestPosition(sessionId),
      restoredFrom: args.restoredFrom ?? null,
      verification: null
    }
    // Snapshotting and pinning took time; the objective may have moved meanwhile. A tree
    // pinned under the old revision is let go again rather than stored as current.
    if (
      args.objectiveRevision !==
      currentCandidateObjectiveRevision(this.deps.records, sessionId, workspace.id)
    ) {
      if (held) {
        const keptRefs = new Set(this.deps.records.heldRefs(sessionId))
        await releaseCandidateTrees(held.gitCommonDir, sessionId, keptRefs).catch(
          (error: unknown) => {
            this.deps.logger.warn('letting go of an unrecorded candidate tree failed', {
              scope: 'pi-candidates',
              error
            })
          }
        )
      }
      return refused('stale-objective')
    }
    const stored = this.deps.records.addCandidate(fields)
    await retainCandidateTrees({
      records: this.deps.records,
      key,
      gitCommonDir: held?.gitCommonDir ?? null,
      logger: this.deps.logger
    })
    const roles = candidateRolesOf(this.deps.records.listCandidates(key))
    return { ok: true, candidate: await candidateViewOf(this.deps.records, stored, roles) }
  }

  /** The git tree the workspace holds right now, or null where there is none to snapshot. */
  async currentInput(sessionId: string): Promise<string | null> {
    const workspace = await this.deps.workspace(sessionId).catch(() => null)
    return currentCandidateInput(workspace)
  }

  /**
   * Promotes one candidate to best verified, only on proof the host resolved itself for this
   * scope, objective and exact tree: the workspace must still hold that tree, and `proofFor`
   * must return passed evidence bound to it. A client's say-so is never consulted.
   */
  async promote(
    sessionId: string,
    args: { objectiveRevision: string; candidate: number }
  ): Promise<PiCandidateRecordResult> {
    const workspace = await this.deps.workspace(sessionId).catch(() => null)
    if (!workspace) {
      return refused('gone')
    }
    if (
      args.objectiveRevision !==
      currentCandidateObjectiveRevision(this.deps.records, sessionId, workspace.id)
    ) {
      return refused('stale-objective')
    }
    const key: CandidateKey = {
      sessionId,
      workspaceId: workspace.id,
      objectiveRevision: args.objectiveRevision
    }
    const candidate = this.deps.records.getCandidate(key, args.candidate)
    if (!candidate) {
      return refused('gone')
    }
    if (candidate.input === null || candidate.releasedAt !== null) {
      return refused('view-only')
    }
    const held = await candidateRecoveryOf(candidate)
    if (held.state !== 'full') {
      return refused('view-only')
    }
    if ((await this.currentInput(sessionId)) !== candidate.input) {
      return refused('unavailable')
    }
    const objectiveRow = this.deps.records.candidateObjectives.currentObjective({
      sessionId,
      workspaceId: workspace.id
    })
    const objectiveStartedAt =
      args.objectiveRevision === piCandidateObjectiveRevision()
        ? 0
        : (objectiveRow?.at ?? Number.MAX_SAFE_INTEGER)
    const proof = this.deps.proofFor
      ? await this.deps
          .proofFor(sessionId, {
            input: candidate.input,
            objectiveRevision: args.objectiveRevision
          })
          .catch(() => null)
      : null
    if (!proof || !promotable(candidate, proof, objectiveStartedAt)) {
      return refused('unavailable')
    }
    // proof took time; an edit meanwhile means it was taken on files that are no longer here
    if ((await this.currentInput(sessionId)) !== candidate.input) {
      return refused('unavailable')
    }
    // ...and the objective may have moved, or retention may have let the candidate go
    if (
      args.objectiveRevision !==
      currentCandidateObjectiveRevision(this.deps.records, sessionId, workspace.id)
    ) {
      return refused('stale-objective')
    }
    const fresh = this.deps.records.getCandidate(key, candidate.seq)
    if (!fresh || fresh.releasedAt !== null || fresh.input !== candidate.input) {
      return refused('view-only')
    }
    this.deps.records.setVerification(candidate.id, proof)
    await retainCandidateTrees({
      records: this.deps.records,
      key,
      gitCommonDir: candidate.gitCommonDir,
      logger: this.deps.logger
    })
    const rows = this.deps.records.listCandidates(key)
    const stored = rows.find((r) => r.seq === candidate.seq) ?? candidate
    return {
      ok: true,
      candidate: await candidateViewOf(this.deps.records, stored, candidateRolesOf(rows))
    }
  }

  /** What taking a candidate back would do now: the diff, what would be lost, whose edits stand. */
  async preview(
    sessionId: string,
    args: { objectiveRevision: string; candidate: number }
  ): Promise<PiCandidatePreview> {
    await this.settleInterrupted()
    const ready = await readyCandidateRestore({
      records: this.deps.records,
      workspace: this.deps.workspace,
      sessionId,
      objectiveRevision: args.objectiveRevision,
      candidateSeq: args.candidate,
      writing: this.writing
    })
    if (!ready.ok) {
      return ready
    }
    const { candidate, root } = ready
    const nowTree = await snapshotWorkspaceTree(root)
    if (!nowTree) {
      return refused('unavailable')
    }
    const plan = await planCandidateRestore({
      candidate,
      root,
      nowTree,
      reference: candidateReferenceOf(this.deps.records, candidate),
      versions: this.deps.versions,
      protectedPaths: this.deps.protectedPaths ?? []
    })
    return previewCandidateRestore({
      records: this.deps.records,
      previews: this.previews,
      sessionId,
      candidate,
      root,
      nowTree,
      plan
    })
  }

  /**
   * Takes the workspace back to what one preview showed, inside the restore fence. The same
   * operation, or the same preview, asked again under the same objective revision and candidate
   * gets the first answer without writing again; asked under another, it is refused.
   * The chat is not touched: no item is appended, no position moves, no spending is handed back.
   */
  async restore(
    sessionId: string,
    args: {
      objectiveRevision: string
      candidate: number
      previewId: string
      operationId: string
      paths?: readonly string[] | null
      includeNotOwned?: boolean
      working: () => boolean
    }
  ): Promise<PiCandidateRestoreResult> {
    await this.settleInterrupted()
    const { records } = this.deps
    const known =
      records.byOperation(sessionId, args.operationId) ??
      records.doneFromPreview(sessionId, args.previewId)
    if (known) {
      return known.objectiveRevision === args.objectiveRevision &&
        known.candidateSeq === args.candidate
        ? resultOfRestore(known)
        : refused('changed')
    }
    const shown = this.previews.get(args.previewId)
    this.previews.delete(args.previewId)
    if (
      !shown ||
      shown.sessionId !== sessionId ||
      shown.candidate !== args.candidate ||
      shown.objectiveRevision !== args.objectiveRevision
    ) {
      return refused('changed')
    }
    const gateway = this.deps.gateway()
    if (!gateway || !records.canWrite()) {
      return refused('unavailable')
    }
    if (args.working()) {
      return refused('busy')
    }
    const ready = await readyCandidateRestore({
      records: this.deps.records,
      workspace: this.deps.workspace,
      sessionId,
      objectiveRevision: args.objectiveRevision,
      candidateSeq: args.candidate,
      writing: this.writing
    })
    if (!ready.ok) {
      return ready
    }
    const { candidate, root } = ready
    const workspaceId = candidate.workspaceId
    return this.deps.fence(sessionId, root, async () => {
      if (args.working()) {
        return refused('busy')
      }
      // The ready check ran before the fence; the objective may have moved since. Inside the
      // fence an advance cannot land (it takes the same fence), so this recheck is decisive.
      if (
        args.objectiveRevision !==
        currentCandidateObjectiveRevision(this.deps.records, sessionId, workspaceId)
      ) {
        return refused('stale-objective')
      }
      const nowTree = await snapshotWorkspaceTree(root)
      if (!nowTree) {
        return refused('unavailable')
      }
      const plan = await planCandidateRestore({
        candidate,
        root,
        nowTree,
        reference: candidateReferenceOf(this.deps.records, candidate),
        versions: this.deps.versions,
        protectedPaths: this.deps.protectedPaths ?? []
      })
      if (plan.token !== shown.token) {
        return refused('changed')
      }
      if (
        args.objectiveRevision !==
        currentCandidateObjectiveRevision(this.deps.records, sessionId, workspaceId)
      ) {
        return refused('stale-objective')
      }
      const selected = selectPlannedRestoreFiles(
        plan,
        args.paths ?? null,
        args.includeNotOwned ?? false
      )
      if (!selected) {
        return refused('changed')
      }
      const result = await applyCandidateRestore(this.transactionDeps(candidate), {
        gateway,
        candidate,
        root,
        workspaceId,
        plan,
        selected,
        previewId: args.previewId,
        operationId: args.operationId
      })
      if (!result.ok && result.reason === 'write-failed') {
        // every file is back, so the same preview can be tried again
        this.previews.set(args.previewId, shown)
      }
      return result
    })
  }

  private transactionDeps(candidate: StoredCandidate): CandidateRestoreDeps {
    return {
      records: this.deps.records,
      owe: this.deps.owe,
      logger: this.deps.logger,
      writing: this.writing,
      pinRestored: () =>
        this.record(candidate.sessionId, {
          objectiveRevision: candidate.objectiveRevision,
          restoredFrom: candidate.seq
        }).then(() => undefined)
    }
  }

  /** What a request that already ran was told; null when it changed nothing, or when the stored
   *  restore belongs to another objective revision or candidate than the replay now names. */
  answerOf(
    sessionId: string,
    operationId: string,
    args?: { objectiveRevision: string; candidate: number }
  ): PiCandidateRestoreResult | null {
    return candidateRestoreAnswer(this.deps.records, sessionId, operationId, args)
  }

  /** Puts back every restore still writing when Quirky stopped. Safe to call again after a failure. */
  settleInterrupted(): Promise<void> {
    const warn = (error: unknown) =>
      this.deps.logger.warn('putting back interrupted candidate restores failed', {
        scope: 'pi-candidates',
        error
      })
    this.settling = this.settling
      .then(() =>
        settleInterruptedCandidateRestores({ ...this.settleDeps(), writing: this.writing })
      )
      .catch((error: unknown) => warn(error))
    return this.settling
  }

  private settleDeps(): CandidateSettleDeps {
    return {
      records: this.deps.records,
      workspace: this.deps.workspace,
      gateway: this.deps.gateway,
      fence: this.deps.fence,
      owe: this.deps.owe,
      logger: this.deps.logger
    }
  }
}
