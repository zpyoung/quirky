// What going back to a Pi candidate would do to each file that differs now, worked out without
// writing anything: the change per file, who provably changed it since, and a token identifying
// the whole plan so a restore can tell whether anything moved since its preview.

import { createHash } from 'node:crypto'
import type {
  PiCandidatePreviewFile,
  PiCandidateReference
} from '../../../../shared/pi-candidate-checkpoint'
import { protectedPathHits } from '../../../../shared/fork-loops/loop-progress'
import type { EditVersions } from '../../../pi/harness-bridge/edit-versions'
import { readRevertFile, type DiskChange, type DiskFile } from '../revert/revert-disk-file'
import { locateRevertFile } from '../revert/revert-path-guard'
import type { StoredCandidate } from './pi-candidate-checkpoint-records'
import { changedPathsBetweenTrees, readCandidateTreeFile } from './pi-candidate-checkpoint-tree'

export type PlannedFile = PiCandidatePreviewFile & { disk: DiskChange | null }
export type Plan = { files: PlannedFile[]; token: string; nowTree: string }

const MODE_EXECUTABLE = 0o755
const MODE_REGULAR = 0o644
const sha256 = (bytes: Buffer | string): string => createHash('sha256').update(bytes).digest('hex')

/**
 * What going back to `candidate` would do to each file that differs now, and whether Pi may
 * decide it alone. A file Pi's edit tools provably changed since is ready; a file changed by
 * anyone else needs the person's explicit say-so; a protected or unreadable one is blocked.
 */
export async function planCandidateRestore(args: {
  candidate: StoredCandidate
  root: string
  nowTree: string
  reference: PiCandidateReference
  versions: Pick<EditVersions, 'provenPathsSince'>
  protectedPaths: readonly string[]
}): Promise<Plan> {
  const { candidate, root, nowTree, versions, protectedPaths } = args
  const tree = candidate.input as string
  const paths = (await changedPathsBetweenTrees(root, tree, nowTree)) ?? []
  const piPaths = versions.provenPathsSince(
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
      blocked || moved
        ? ('unknown' as const)
        : piPaths.has(path)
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
