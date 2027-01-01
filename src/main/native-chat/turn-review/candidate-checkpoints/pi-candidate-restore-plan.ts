// What going back to a Pi candidate would do to each file that differs now, worked out without
// writing anything: the change per file, who provably changed it since, and a token identifying
// the whole plan so a restore can tell whether anything moved since its preview.

import { createHash, randomUUID } from 'node:crypto'
import { realpath } from 'node:fs/promises'
import type {
  PiCandidatePreview,
  PiCandidatePreviewFile,
  PiCandidateReference,
  PiCandidateRefusal
} from '../../../../shared/pi-candidate-checkpoint'
import { protectedPathHits } from '../../../../shared/fork-loops/loop-progress'
import type { EditVersions } from '../../../pi/harness-bridge/edit-versions'
import { readRevertFile, type DiskChange, type DiskFile } from '../revert/revert-disk-file'
import { locateRevertFile } from '../revert/revert-path-guard'
import type {
  CandidateKey,
  PiCandidateCheckpointRecords,
  StoredCandidate
} from './pi-candidate-checkpoint-records'
import type { CandidateWorkspace } from './pi-candidate-checkpoints'
import { currentCandidateObjectiveRevision } from './pi-candidate-objective-authority'
import { candidateRecoveryOf, candidateReferenceOf } from './pi-candidate-views'
import {
  changedPathsBetweenTrees,
  patchBetweenCandidateTrees,
  readCandidateTreeFile
} from './pi-candidate-checkpoint-tree'

export type PlannedFile = PiCandidatePreviewFile & { disk: DiskChange | null }
export type Plan = { files: PlannedFile[]; token: string; nowTree: string }

const MODE_EXECUTABLE = 0o755
const MODE_REGULAR = 0o644
const sha256 = (bytes: Buffer | string): string => createHash('sha256').update(bytes).digest('hex')

/**
 * What going back to `candidate` would do to each file that differs now, and whether Pi may
 * decide it alone. A file that holds only what Pi's edit tools made of the candidate's is ready; one
 * anyone else changed too needs the person's explicit say-so; a protected or unreadable one is
 * blocked.
 */
export async function planCandidateRestore(args: {
  candidate: StoredCandidate
  root: string
  nowTree: string
  reference: PiCandidateReference
  versions: Pick<EditVersions, 'provenChangesSince'>
  protectedPaths: readonly string[]
}): Promise<Plan> {
  const { candidate, root, nowTree, versions, protectedPaths } = args
  const tree = candidate.input as string
  const paths = (await changedPathsBetweenTrees(root, tree, nowTree)) ?? []
  const isChangeOfPi = versions.provenChangesSince(
    candidate.sessionId,
    { id: candidate.workspaceId, root: candidate.rootIdentity },
    candidate.editPosition
  )
  const protectedHits = new Set(protectedPathHits(paths, [...protectedPaths]))
  const files: PlannedFile[] = []
  for (const path of [...paths].sort()) {
    const location = await locateRevertFile(root, path)
    const disk: DiskFile | null = location ? await readRevertFile(location) : null
    const target = await readCandidateTreeFile(root, tree, path)
    let blocked: string | null = null
    let change: DiskChange | null = null
    if (!location || !disk) {
      blocked = 'it is reached through a link'
    } else if (disk.kind === 'other' || disk.kind === 'too-large') {
      blocked = disk.kind === 'other' ? 'it is not a regular file now' : 'it is over 5 MB'
    } else if (target.kind === 'other') {
      blocked = 'the candidate holds a link, a submodule or a file over 5 MB there'
    } else if (target.kind === 'missing') {
      change =
        disk.kind === 'missing'
          ? null
          : { kind: 'remove', file: location, before: disk.bytes, mode: disk.mode }
    } else if (disk.kind === 'missing') {
      change = {
        kind: 'create',
        file: location,
        after: target.bytes,
        mode: target.executable ? MODE_EXECUTABLE : MODE_REGULAR,
        exactMode: false
      }
    } else if (((disk.mode & 0o111) !== 0) !== target.executable) {
      blocked = 'its executable bit changed; set it by hand first'
    } else {
      change = disk.bytes.equals(target.bytes)
        ? null
        : { kind: 'replace', file: location, before: disk.bytes, after: target.bytes }
    }
    // the bytes ownership was worked out for must still be the bytes on disk
    let moved = false
    if (location && disk && !blocked) {
      const seen = await readCandidateTreeFile(root, nowTree, path)
      moved =
        seen.kind === 'file' && disk.kind === 'file'
          ? !seen.bytes.equals(disk.bytes)
          : seen.kind === 'file' || disk.kind === 'file'
            ? seen.kind !== disk.kind
            : false
    }
    if (!blocked && change === null && !moved) {
      continue
    }
    const owner =
      !blocked &&
      !moved &&
      isChangeOfPi(
        path,
        target.kind === 'file' ? target.bytes : null,
        disk?.kind === 'file' ? disk.bytes : null
      )
        ? ('pi' as const)
        : ('unknown' as const)
    const label: PiCandidatePreviewFile['change'] =
      change?.kind ??
      (target.kind === 'missing' ? 'remove' : disk?.kind === 'missing' ? 'create' : 'replace')
    const shown: PiCandidatePreviewFile = {
      path,
      change: label,
      owner,
      state: 'blocked',
      reason: null,
      beforeDigest: disk?.kind === 'file' ? sha256(disk.bytes) : null,
      afterDigest: target.kind === 'file' ? sha256(target.bytes) : null
    }
    if (moved) {
      files.push({
        ...shown,
        state: 'blocked',
        reason: 'it changed while it was being read',
        disk: null
      })
    } else if (blocked) {
      files.push({ ...shown, reason: blocked, disk: null })
    } else if (protectedHits.has(path)) {
      files.push({ ...shown, state: 'blocked', reason: 'it is a protected path', disk: null })
    } else if (owner === 'pi') {
      files.push({ ...shown, state: 'ready', disk: change })
    } else {
      files.push({
        ...shown,
        state: 'needs-consent',
        reason: 'Quirky cannot prove Pi changed this since the candidate',
        disk: change
      })
    }
  }
  const basis = files.map((f) => [
    f.path,
    f.owner,
    f.state,
    f.disk?.kind ?? null,
    f.beforeDigest,
    f.afterDigest
  ])
  return { files, token: sha256(JSON.stringify([args.reference, basis])), nowTree }
}

/**
 * Files a restore may write: Pi's own by default; anyone else's only when the person asked
 * for them by name and said to include files Quirky cannot prove Pi changed. Null when the
 * request names a file the plan cannot honour.
 */
export function selectPlannedRestoreFiles(
  plan: Plan,
  paths: readonly string[] | null,
  includeNotOwned: boolean
): PlannedFile[] | null {
  const wanted = paths ? new Set(paths) : null
  const selected: PlannedFile[] = []
  for (const file of plan.files) {
    if (file.state === 'blocked' || !file.disk) {
      if (wanted?.has(file.path)) {
        return null
      }
      continue
    }
    if (wanted) {
      if (!wanted.has(file.path)) {
        continue
      }
      if (file.state === 'needs-consent' && !includeNotOwned) {
        return null
      }
    } else if (file.state === 'needs-consent') {
      // unowned files are restored only when named; a blanket include is never enough
      continue
    }
    selected.push(file)
  }
  if (wanted) {
    for (const path of wanted) {
      if (!plan.files.some((f) => f.path === path)) {
        return null
      }
    }
  }
  return selected
}

/**
 * The candidate behind a preview or restore request, or why it cannot be acted on: the chat
 * must be on this host under the host's current objective revision, the candidate must exist
 * under that revision with its files still held, the workspace folder must still be the folder it
 * was pinned from, and no earlier restore may have left files there half changed.
 */
export async function readyCandidateRestore(args: {
  records: PiCandidateCheckpointRecords
  workspace(sessionId: string): Promise<CandidateWorkspace | null>
  sessionId: string
  objectiveRevision: string
  candidateSeq: number
  /** Restores this process is writing, which only look interrupted. */
  writing: ReadonlySet<number>
}): Promise<
  | { ok: true; candidate: StoredCandidate; root: string; workspaceRoot: string | null }
  | { ok: false; reason: PiCandidateRefusal }
> {
  const { records, sessionId, objectiveRevision, candidateSeq } = args
  const refused = (reason: PiCandidateRefusal): { ok: false; reason: PiCandidateRefusal } => ({
    ok: false,
    reason
  })
  const workspace = await args.workspace(sessionId).catch(() => null)
  if (!workspace) {
    return refused('gone')
  }
  if (objectiveRevision !== currentCandidateObjectiveRevision(records, sessionId, workspace.id)) {
    return refused('stale-objective')
  }
  const key: CandidateKey = { sessionId, workspaceId: workspace.id, objectiveRevision }
  const candidate = records.getCandidate(key, candidateSeq)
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
  // putting that one back later would take the files this one restored back with it
  const isUnsettled = records
    .applying()
    .some(
      (restore) =>
        restore.sessionId === sessionId &&
        restore.workspaceId === workspace.id &&
        restore.folder === root &&
        !args.writing.has(restore.id) &&
        records.getCandidate(restore, restore.candidateSeq)?.rootIdentity === candidate.rootIdentity
    )
  return isUnsettled
    ? refused('unavailable')
    : { ok: true, candidate, root, workspaceRoot: workspace.root }
}

const PREVIEW_DIFF_LIMIT = 64 * 1024
const PREVIEWS_KEPT = 200

/** A preview as shown, by the token its plan carried; a restore must name it back unchanged. */
export type ShownCandidatePreview = {
  sessionId: string
  workspaceId: string
  objectiveRevision: string
  candidate: number
  token: string
}

/**
 * Shows what taking the candidate back would do now: stores the preview under the host's
 * current objective (refusing when the objective moved while the plan was made), and returns
 * the diff, expected losses and outstanding edits over the planned paths.
 */
export async function previewCandidateRestore(args: {
  records: PiCandidateCheckpointRecords
  previews: Map<string, ShownCandidatePreview>
  sessionId: string
  candidate: StoredCandidate
  root: string
  nowTree: string
  plan: Plan
}): Promise<PiCandidatePreview> {
  const { records, previews, sessionId, candidate, root, nowTree, plan } = args
  if (
    candidate.objectiveRevision !==
    currentCandidateObjectiveRevision(records, sessionId, candidate.workspaceId)
  ) {
    return { ok: false, reason: 'stale-objective' }
  }
  const previewId = randomUUID()
  previews.set(previewId, {
    sessionId,
    workspaceId: candidate.workspaceId,
    objectiveRevision: candidate.objectiveRevision,
    candidate: candidate.seq,
    token: plan.token
  })
  for (const oldest of [...previews.keys()].slice(0, -PREVIEWS_KEPT)) {
    previews.delete(oldest)
  }
  const paths = plan.files.map((f) => f.path)
  let diff = ''
  if (candidate.input && nowTree !== candidate.input && paths.length > 0) {
    diff = await patchBetweenCandidateTrees(root, nowTree, candidate.input, paths).catch(() => '')
  }
  const diffTruncated = diff.length > PREVIEW_DIFF_LIMIT
  return {
    ok: true,
    previewId,
    reference: candidateReferenceOf(records, candidate),
    files: plan.files.map(({ disk: _disk, ...file }) => file),
    diff: diffTruncated ? diff.slice(0, PREVIEW_DIFF_LIMIT) : diff,
    diffTruncated,
    losses: plan.files.filter((f) => f.change !== 'create').map((f) => f.path),
    outstanding: plan.files.filter((f) => f.owner === 'unknown').map((f) => f.path),
    recovery: await candidateRecoveryOf(candidate)
  }
}
