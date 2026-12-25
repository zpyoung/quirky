import { createHash } from 'node:crypto'
import { posix } from 'node:path'
import type { CheckInput } from '../../packages/plugin-sdk/check-results'
import {
  lookupOwnership,
  ownershipEvidencePaths,
  type OwnershipMap
} from '../../packages/plugin-sdk/ownership'
import { readHardenedReportBytes } from '../fork-heimdall/hardened-report-file-reader'
import { gitExecFileAsyncBuffer } from '../git/command-runner/git-exec-file'
import {
  objectiveGitCommandForTarget,
  workspaceFilesystemRoot,
  type ObjectiveWorkspaceTarget
} from './content-identity'
import type { ObjectiveStore } from './objective-store'
import type { OwnershipBase } from './objective-store-ownership'
import { captureObjectiveWorkspaceBaseline } from './observed-workspace-changes'

const MAX_MAP_BYTES = 4 * 1024 * 1024
const MAX_EVIDENCE_BYTES = 16 * 1024 * 1024

type ReadBase = (path: string, maxBytes: number) => Promise<Buffer | null>

function sha256(content: Buffer | string): string {
  return createHash('sha256').update(content).digest('hex')
}

export function ownershipBaselineFingerprint(watcherId: string): string {
  return `ownership-base:${watcherId}`
}

/** A folder has no commit, so its input is the digest of what was read. */
export function ownershipBaseInput(base: OwnershipBase): CheckInput {
  return base.commit === null
    ? { kind: 'folder-manifest', manifest: sha256(JSON.stringify([base.map, base.files])) }
    : { kind: 'git-worktree', base: null, head: base.commit, changes: 'clean' }
}

async function committedReader(
  target: ObjectiveWorkspaceTarget
): Promise<{ commit: string | null; read: ReadBase }> {
  const run = objectiveGitCommandForTarget(target)
  const head = await run(['rev-parse', '--verify', '--end-of-options', 'HEAD^{commit}'])
  const commit = head.stdout.trim()
  return {
    commit,
    read: async (path, maxBytes) => {
      const entry = await run(['--literal-pathspecs', 'ls-tree', '--full-tree', commit, '--', path])
      if (entry.stdout.length === 0) {
        return null
      }
      // The map holds digests of the stored bytes, which decoding to text can change.
      const blob = await gitExecFileAsyncBuffer(['cat-file', 'blob', `${commit}:${path}`], {
        cwd: workspaceFilesystemRoot(target),
        admissionTier: 'background',
        maxBuffer: maxBytes
      })
      return blob.stdout
    }
  }
}

function folderReader(target: ObjectiveWorkspaceTarget): ReadBase {
  return async (path, maxBytes) => {
    const read = await readHardenedReportBytes({
      reportPath: posix.join(target.workspacePath, ...path.split('/')),
      authorityRoot: target.workspacePath,
      maxBytes
    })
    if (!('ok' in read)) {
      return read.buffer
    }
    if (read.reason === 'missing') {
      return null
    }
    throw new Error(`Ownership evidence ${path} is ${read.reason}`)
  }
}

const NO_FILES: CheckInput = { kind: 'folder-manifest', manifest: sha256('') }

/** The lookup checks the whole map before it answers, even when nothing is asked. */
function isOwnershipMap(value: unknown): value is OwnershipMap {
  try {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a wrong shape throws here or is refused by the lookup; either way it reads as unusable.
    const map = value as OwnershipMap
    const { project, member } = map.scope
    const answer = lookupOwnership(
      { version: 1, project, member, input: NO_FILES, changes: [] },
      {
        map,
        grant: { id: 'map-check', revision: '1', project, members: [member] },
        snapshot: { input: NO_FILES, files: {} }
      }
    )
    return answer.status === 'answered'
  } catch {
    return false
  }
}

export function usableOwnershipMap(base: OwnershipBase | null): OwnershipMap | null {
  return isOwnershipMap(base?.map) ? base.map : null
}

/**
 * Reads the map and its evidence once, before the objective changes anything, and records the
 * workspace so the finished work can be compared with it.
 */
export async function ensureOwnershipBase(args: {
  objectiveStore: ObjectiveStore
  watcherId: string
  target: ObjectiveWorkspaceTarget
  mapPath: string
}): Promise<OwnershipBase> {
  const { objectiveStore, watcherId, target, mapPath } = args
  const stored = objectiveStore.ownership.base(watcherId)
  if (stored) {
    return stored
  }
  const { commit, read } =
    target.kind === 'git'
      ? await committedReader(target)
      : { commit: null, read: folderReader(target) }
  const source = await read(mapPath, MAX_MAP_BYTES)
  let map: unknown = null
  try {
    map = source && JSON.parse(source.toString('utf8'))
  } catch {
    // An unreadable map is reported as unknown ownership, the same as one the lookup refuses.
  }
  const files: OwnershipBase['files'] = {}
  for (const path of isOwnershipMap(map) ? ownershipEvidencePaths(map) : []) {
    const content = await read(path, MAX_EVIDENCE_BYTES)
    files[path] = content && sha256(content)
  }
  const base = { mapPath, map, commit, files }
  if (!objectiveStore.ownership.isReadOnly()) {
    await captureObjectiveWorkspaceBaseline(target, ownershipBaselineFingerprint(watcherId))
    objectiveStore.ownership.saveBase(watcherId, base)
  }
  return base
}
