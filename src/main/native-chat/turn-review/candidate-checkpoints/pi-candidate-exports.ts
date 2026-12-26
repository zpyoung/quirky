// Disposable copies of Pi candidates: materialize a pinned tree outside the workspace,
// hand out its path, and delete it only after revalidating that the folder is still that
// copy, still registered, and holds nothing beyond the candidate. A copy holding the
// person's own work is retained, never force-removed. The workspace is never touched.

import { randomUUID } from 'node:crypto'
import { mkdtemp, readdir, realpath, rmdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import type {
  PiCandidateExportCleanupResult,
  PiCandidateExportResult,
  PiCandidateExportView,
  PiCandidateExports as PiCandidateExportsView,
  PiCandidateRefusal
} from '../../../../shared/pi-candidate-checkpoint'
import type { StructuredAgentSessionLogger } from '../../agent-session-wire/structured-agent-session-logger'
import type {
  CandidateKey,
  PiCandidateCheckpointRecords,
  StoredCandidate
} from './pi-candidate-checkpoint-records'
import type { StoredCandidateExport } from './pi-candidate-export-records'
import {
  candidateExportDirty,
  candidateExportIdentity,
  heldCommitOf,
  materializeCandidateExport,
  treeOfCommit,
  registeredWorktreePaths,
  removeCandidateExport
} from './pi-candidate-checkpoint-tree'
import { candidateRecoveryOf } from './pi-candidate-views'
import type { CandidateWorkspace } from './pi-candidate-checkpoints'

const EXPORT_PARENT_PREFIX = 'quirky-pi-candidate-export-'

const refused = (reason: PiCandidateRefusal): { ok: false; reason: PiCandidateRefusal } => ({
  ok: false,
  reason
})

/**
 * Removes `parent` only when it is provably the empty folder this host made for one export:
 * canonical path directly under the canonical temp dir, our prefix, and nothing inside.
 * Anything else — a sibling file, a foreign folder, a partial checkout — is left exactly as
 * it is. Recursive removal of a recorded parent is never safe: the path may hold a stranger.
 */
async function removeIfEmptyExportParent(parent: string): Promise<boolean> {
  const canonical = await realpath(parent).catch(() => null)
  const tmp = await realpath(tmpdir()).catch(() => null)
  if (
    !canonical ||
    canonical !== parent ||
    !tmp ||
    dirname(canonical) !== tmp ||
    !basename(canonical).startsWith(EXPORT_PARENT_PREFIX)
  ) {
    return false
  }
  const entries = await readdir(canonical).catch(() => null)
  if (!entries || entries.length > 0) {
    return false
  }
  try {
    await rmdir(canonical)
    return true
  } catch {
    return false
  }
}

/** Whether `parent` is exactly the recorded export folder for `path` and nothing else. */
async function isCanonicalExportParent(parent: string): Promise<boolean> {
  const canonical = await realpath(parent).catch(() => null)
  const tmp = await realpath(tmpdir()).catch(() => null)
  return (
    canonical !== null &&
    canonical === parent &&
    tmp !== null &&
    dirname(canonical) === tmp &&
    basename(canonical).startsWith(EXPORT_PARENT_PREFIX)
  )
}

function exportViewOf(candidateExport: StoredCandidateExport): PiCandidateExportView {
  return {
    id: candidateExport.id,
    candidate: candidateExport.candidateSeq,
    path: candidateExport.path,
    at: candidateExport.at,
    cleanedAt: candidateExport.cleanedAt
  }
}

type CandidateExportsDeps = {
  records: PiCandidateCheckpointRecords
  workspace(sessionId: string): Promise<CandidateWorkspace | null>
  logger: Pick<StructuredAgentSessionLogger, 'warn'>
}

export class PiCandidateExports {
  /** Cleanups this process is running, so a double click or a retry joins the first. */
  private readonly cleanups = new Map<string, Promise<PiCandidateExportCleanupResult>>()
  /** Exports this process is still materializing; cleanup must not race their creation. */
  private readonly creating = new Set<string>()

  constructor(private readonly deps: CandidateExportsDeps) {}

  /**
   * Copies one candidate's files into a disposable folder outside the workspace, recorded
   * before it is handed out so cleanup still finds it after a restart. View-only and gone
   * candidates have nothing to copy. On failure the copy is unregistered best-effort and
   * its folder is removed only when provably the empty folder just made.
   */
  async exportCandidate(
    sessionId: string,
    args: { objectiveRevision: string; candidate: number }
  ): Promise<PiCandidateExportResult> {
    const ready = await this.ready(sessionId, args.objectiveRevision, args.candidate)
    if (!ready.ok) {
      return ready
    }
    const { candidate, root } = ready
    if (!candidate.heldRef || !candidate.gitCommonDir) {
      return refused('view-only')
    }
    const parent = await mkdtemp(join(tmpdir(), EXPORT_PARENT_PREFIX)).catch(() => null)
    if (!parent) {
      return refused('unavailable')
    }
    const canonicalParent = await realpath(parent).catch(() => parent)
    const destination = join(canonicalParent, 'workspace')
    const id = randomUUID()
    const creatingKey = `${sessionId}:${id}`
    this.creating.add(creatingKey)
    try {
      const heldCommit = await heldCommitOf(root, candidate.heldRef)
      // The checkout is made from this immutable commit, never the mutable ref; the commit
      // must still hold exactly the candidate's pinned tree before anything is recorded.
      const heldTree = heldCommit ? await treeOfCommit(root, heldCommit) : null
      if (!heldCommit || heldTree === null || heldTree !== candidate.input) {
        await removeIfEmptyExportParent(canonicalParent)
        return refused('unavailable')
      }
      let stored: StoredCandidateExport
      try {
        stored = this.deps.records.candidateExports.addExport({
          id,
          sessionId,
          workspaceId: candidate.workspaceId,
          objectiveRevision: candidate.objectiveRevision,
          candidateSeq: candidate.seq,
          folder: candidate.folder,
          path: destination,
          gitCommonDir: candidate.gitCommonDir,
          heldRef: candidate.heldRef,
          heldCommit
        })
      } catch {
        await removeIfEmptyExportParent(canonicalParent)
        return refused('unavailable')
      }
      try {
        await materializeCandidateExport(root, heldCommit, destination)
      } catch {
        await removeCandidateExport(candidate.gitCommonDir, destination).catch(() => undefined)
        if (await removeIfEmptyExportParent(canonicalParent)) {
          this.deps.records.candidateExports.markExportCleaned(stored.id)
        }
        return refused('unavailable')
      }
      return { ok: true, export: exportViewOf(stored) }
    } finally {
      this.creating.delete(creatingKey)
    }
  }

  /** Every disposable copy made of this objective revision's candidates, cleaned-up ones too. */
  async exportsOf(sessionId: string, objectiveRevision: string): Promise<PiCandidateExportsView> {
    const workspace = await this.deps.workspace(sessionId).catch(() => null)
    if (!workspace) {
      return { exports: [] }
    }
    const key: CandidateKey = {
      sessionId,
      workspaceId: workspace.id,
      objectiveRevision
    }
    return { exports: this.deps.records.candidateExports.exportsOf(key).map(exportViewOf) }
  }

  /** Deletes one disposable copy, joining a cleanup already running for it in this process. */
  async cleanupExport(
    sessionId: string,
    exportId: string
  ): Promise<PiCandidateExportCleanupResult> {
    const key = `${sessionId}:${exportId}`
    const running = this.cleanups.get(key)
    if (running) {
      return running
    }
    const promise = this.cleanupExportOnce(sessionId, exportId).finally(() => {
      this.cleanups.delete(key)
    })
    this.cleanups.set(key, promise)
    return promise
  }

  /**
   * The one deletion path. Revalidates the recorded folder, its registration and HEAD, and
   * refuses a copy holding anything beyond the candidate (ignored files included): such a
   * copy is retained for its owner to remove by hand, after which a retry here settles it.
   * The parent folder goes only when provably empty; a missing destination whose parent is
   * not provably empty is left untouched, since it may be someone else's folder now.
   * Cleaned is marked only after the copy is actually gone.
   */
  private async cleanupExportOnce(
    sessionId: string,
    exportId: string
  ): Promise<PiCandidateExportCleanupResult> {
    const stored = this.deps.records.candidateExports.exportById(sessionId, exportId)
    if (!stored) {
      return refused('gone')
    }
    if (stored.cleanedAt !== null) {
      return { ok: true }
    }
    if (this.creating.has(`${sessionId}:${exportId}`)) {
      return refused('busy')
    }
    const parent = dirname(stored.path)
    if (!(await isCanonicalExportParent(parent))) {
      return refused('unavailable')
    }
    const identity = await candidateExportIdentity({
      destination: stored.path,
      gitCommonDir: stored.gitCommonDir,
      expectedCommit: stored.heldCommit
    })
    if (identity === 'replaced') {
      return refused('unavailable')
    }
    if (identity === 'missing') {
      const registered = await registeredWorktreePaths(stored.gitCommonDir)
      // Unreadable registrations cannot prove the copy is unregistered; a still-registered
      // path keeps its stale registration for its owner, never pruned from here.
      if (registered === null || registered.includes(stored.path)) {
        return refused('unavailable')
      }
      if (!(await removeIfEmptyExportParent(parent))) {
        return refused('unavailable')
      }
      this.deps.records.candidateExports.markExportCleaned(stored.id)
      return { ok: true }
    }
    const dirty = await candidateExportDirty(stored.path)
    if (dirty === null) {
      return refused('unavailable')
    }
    if (dirty) {
      return refused('changed')
    }
    try {
      await removeCandidateExport(stored.gitCommonDir, stored.path)
    } catch (error) {
      this.warnCleanupFailed(exportId, 'removing an exported candidate worktree failed', error)
      return refused('unavailable')
    }
    if (!(await removeIfEmptyExportParent(parent))) {
      return refused('unavailable')
    }
    this.deps.records.candidateExports.markExportCleaned(stored.id)
    return { ok: true }
  }

  private warnCleanupFailed(exportId: string, message: string, error: unknown): void {
    this.deps.logger.warn(message, { scope: 'pi-candidates', exportId, error })
  }

  /** The candidate behind an export request, or why it cannot be copied. Mirrors the restore
   *  readiness check: same workspace, same folder, files still held. */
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
}
