// Pi-Bolt candidate checkpoints on one host: pinning a chat workspace state per objective
// revision, showing what taking it back would lose, and taking it back inside the same restore
// fence the loop recovery (FAB-18) and turn undo (FAB-44) use. Restoring writes files only: it
// appends nothing to the chat, rewords no message, and hands no budget back. A candidate becomes
// the best verified one only from evidence bound to its exact pinned tree, never from a claim.

import { randomUUID } from 'node:crypto'
import { realpath } from 'node:fs/promises'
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
  RECENT_CANDIDATES_KEPT,
  resultOfRestore,
  type CandidateKey,
  type PiCandidateCheckpointRecords,
  type StoredCandidate
} from './pi-candidate-checkpoint-records'
import {
  holdCandidateTree,
  patchBetweenCandidateTrees,
  releaseCandidateTrees,
  snapshotWorkspaceTree,
  type HeldCandidateTree
} from './pi-candidate-checkpoint-tree'
import {
  candidateObjectiveState,
  currentCandidateObjectiveRevision,
  setCandidateObjective
} from './pi-candidate-objective-authority'
import { planCandidateRestore, selectPlannedRestoreFiles } from './pi-candidate-restore-plan'
import {
  applyCandidateRestore,
  settleCandidateRestore,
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

const PREVIEW_DIFF_LIMIT = 64 * 1024
const PREVIEWS_KEPT = 200

export type CandidateWorkspace = {
  id: string
  /** The folder the chat's agent runs in. */
  folder: string
}

type CandidateDeps = {
  records: PiCandidateCheckpointRecords
  versions: Pick<EditVersions, 'latestPosition' | 'provenPathsSince'>
  workspace(sessionId: string): Promise<CandidateWorkspace | null>
  /** Without a way to ask the windows, restoring could lose what one of them holds. */
  gateway(): Pick<UnsavedTextGateway, 'collect'> | undefined
  /** The one guard every file restore on this host takes. */
  fence<T>(sessionId: string, folder: string, task: () => Promise<T>): Promise<T>
  /** Owes the agent a word on files a restore changed, or left changed. Stores a note only. */
  owe(sessionId: string, operationId: string, paths: readonly string[]): void
  logger: Pick<StructuredAgentSessionLogger, 'warn'>
  now?: () => number
  /** Resolves host proof that `input` passed, or null. Absent or null never promotes. */
  proofFor?(sessionId: string, input: string): Promise<PiCandidateVerification | null>
  /** Paths a restore must never touch, whatever the preview said. */
  protectedPaths?: readonly string[]
}

type ShownPreview = {
  sessionId: string
  workspaceId: string
  objectiveRevision: string
  candidate: number
  token: string
}

const refused = (reason: PiCandidateRefusal): { ok: false; reason: PiCandidateRefusal } => ({
  ok: false,
  reason
})

/** Whether host evidence may promote this candidate: passed, and measured on its exact tree. */
function promotable(candidate: StoredCandidate, verification: PiCandidateVerification): boolean {
  return (
    candidate.input !== null &&
    candidate.releasedAt === null &&
    verification.status === 'passed' &&
    verification.ref.trim() !== '' &&
    verification.input === candidate.input
  )
}

export class PiCandidateCheckpoints {
  private readonly previews = new Map<string, ShownPreview>()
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
    args: { expectedCurrent: string | null; label?: string | null }
  ): Promise<PiCandidateObjectiveSetResult> {
    const workspace = await this.deps.workspace(sessionId).catch(() => null)
    if (!workspace) {
      return refused('gone')
    }
    return setCandidateObjective(this.deps.records, sessionId, workspace.id, args)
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
    const stored = this.deps.records.addCandidate({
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
    })
    await this.retain(key, held?.gitCommonDir ?? null)
    const roles = candidateRolesOf(this.deps.records.listCandidates(key))
    return { ok: true, candidate: await candidateViewOf(this.deps.records, stored, roles) }
  }

  /** Keeps this objective's baseline, best verified and newest few pinned; lets the rest go.
   *  Trees pinned for other objectives of the same chat are never let go here. */
  private async retain(key: CandidateKey, gitCommonDir: string | null): Promise<void> {
    const rows = this.deps.records.listCandidates(key)
    const roles = candidateRolesOf(rows)
    const keep = new Set<number>([
      ...roles.keys(),
      ...rows.slice(-RECENT_CANDIDATES_KEPT).map((r) => r.seq)
    ])
    const released = this.deps.records.prune(key, keep)
    if (gitCommonDir && released.length > 0) {
      const keptRefs = new Set(this.deps.records.heldRefs(key.sessionId))
      await releaseCandidateTrees(gitCommonDir, key.sessionId, keptRefs).catch((error: unknown) => {
        this.deps.logger.warn('letting go of candidate trees failed', {
          scope: 'pi-candidates',
          error
        })
      })
    }
  }

  /** The git tree the workspace holds right now, or null where there is none to snapshot. */
  async currentInput(sessionId: string): Promise<string | null> {
    const workspace = await this.deps.workspace(sessionId).catch(() => null)
    if (!workspace) {
      return null
    }
    const folder = await realpath(workspace.folder).catch(() => null)
    return folder ? snapshotWorkspaceTree(folder) : null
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
    const proof = this.deps.proofFor
      ? await this.deps.proofFor(sessionId, candidate.input).catch(() => null)
      : null
    if (!proof || !promotable(candidate, proof)) {
      return refused('unavailable')
    }
    // proof took time; an edit meanwhile means it was taken on files that are no longer here
    if ((await this.currentInput(sessionId)) !== candidate.input) {
      return refused('unavailable')
    }
    this.deps.records.setVerification(candidate.id, proof)
    await this.retain(key, candidate.gitCommonDir)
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
    const ready = await this.ready(sessionId, args.objectiveRevision, args.candidate)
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
    const previewId = randomUUID()
    this.previews.set(previewId, {
      sessionId,
      workspaceId: candidate.workspaceId,
      objectiveRevision: candidate.objectiveRevision,
      candidate: candidate.seq,
      token: plan.token
    })
    for (const oldest of [...this.previews.keys()].slice(0, -PREVIEWS_KEPT)) {
      this.previews.delete(oldest)
    }
    const paths = plan.files.map((f) => f.path)
    let diff = ''
    if (candidate.input && nowTree !== candidate.input && paths.length > 0) {
      diff = await patchBetweenCandidateTrees(root, nowTree, candidate.input, paths).catch(() => '')
    }
    const diffTruncated = diff.length > PREVIEW_DIFF_LIMIT
    return {
      ok: true,
      previewId: previewId || randomUUID(),
      reference: candidateReferenceOf(this.deps.records, candidate),
      files: plan.files.map(({ disk: _disk, ...file }) => file),
      diff: diffTruncated ? diff.slice(0, PREVIEW_DIFF_LIMIT) : diff,
      diffTruncated,
      losses: plan.files.filter((f) => f.change !== 'create').map((f) => f.path),
      outstanding: plan.files.filter((f) => f.owner === 'unknown').map((f) => f.path),
      recovery: await candidateRecoveryOf(candidate)
    }
  }

  private async ready(
    sessionId: string,
    objectiveRevision: string,
    candidateSeq: number
  ): Promise<
    | { ok: true; candidate: StoredCandidate; root: string }
    | { ok: false; reason: PiCandidateRefusal }
  > {
    const workspace = await this.deps.workspace(sessionId).catch(() => null)
    if (!workspace) {
      return refused('gone')
    }
    if (
      objectiveRevision !==
      currentCandidateObjectiveRevision(this.deps.records, sessionId, workspace.id)
    ) {
      return refused('stale-objective')
    }
    const key: CandidateKey = { sessionId, workspaceId: workspace.id, objectiveRevision }
    const candidate = this.deps.records.getCandidate(key, candidateSeq)
    if (!candidate) {
      return refused('gone')
    }
    if (candidate.input === null || candidate.releasedAt !== null) {
      return refused('view-only')
    }
    const root = await realpath(workspace.folder).catch(() => null)
    if (!root || root !== candidate.folder) {
      return refused('changed')
    }
    const recovery = await candidateRecoveryOf(candidate)
    if (recovery.state !== 'full') {
      return refused('view-only')
    }
    return { ok: true, candidate, root }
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
    const ready = await this.ready(sessionId, args.objectiveRevision, args.candidate)
    if (!ready.ok) {
      return ready
    }
    const { candidate, root } = ready
    const workspaceId = candidate.workspaceId
    return this.deps.fence(sessionId, root, async () => {
      if (args.working()) {
        return refused('busy')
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
    const known = this.deps.records.byOperation(sessionId, operationId)
    if (!known || known.state === 'applying') {
      return null
    }
    if (
      args &&
      (known.objectiveRevision !== args.objectiveRevision || known.candidateSeq !== args.candidate)
    ) {
      return null
    }
    return resultOfRestore(known)
  }

  /** Puts back every restore still writing when Quirky stopped. Safe to call again after a failure. */
  settleInterrupted(): Promise<void> {
    const warn = (restoreId: number | undefined, error: unknown) =>
      this.deps.logger.warn('putting back an interrupted candidate restore failed', {
        scope: 'pi-candidates',
        ...(restoreId === undefined ? {} : { restoreId }),
        error
      })
    this.settling = this.settling
      .then(async () => {
        for (const restore of this.deps.records.applying().toReversed()) {
          if (!this.writing.has(restore.id)) {
            await settleCandidateRestore(this.settleDeps(), restore.id).catch((error: unknown) =>
              warn(restore.id, error)
            )
          }
        }
      })
      .catch((error: unknown) => warn(undefined, error))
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
