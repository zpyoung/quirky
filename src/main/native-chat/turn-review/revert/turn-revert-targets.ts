// Turns the client's targets into the files a revert works on, with everything the turn's
// snapshots say about each. Nothing here reads the working files' content or touches a window.

import type { TurnChangesFile } from '../../../../shared/agent-session-journal-v1-items'
import type { FileOutcomeReason, TurnRevertTarget } from '../../../../shared/turn-changes-review'
import { parseUnifiedPatchHunks } from '../../../../shared/unified-patch-hunks'
import { removePatchHunks } from './remove-patch-hunks'
import { locateRevertFile, type RevertLocation } from './revert-path-guard'
import { decodeRevertText } from './revert-text-form'
import { readTurnFilePatch } from './turn-file-patch'
import {
  hasContentFilter,
  readTreeVersion,
  REVERT_MAX_FILE_BYTES,
  type TreeVersion
} from './turn-tree-version'

/** The turn's retained trees and file list. */
export type TurnRevertSource = {
  folder: string
  fromTree: string
  toTree: string
  /** `folder` below the repository top level: empty, or ending in `/`. */
  prefix: string
  files: readonly TurnChangesFile[]
}

export type RevertFile = { path: string; location: RevertLocation } & (
  | {
      kind: 'hunks'
      /** The turn's end text, and that text without the picked changes. */
      base: string
      theirs: string
      hunkIds: string[]
      allHunkIds: string[]
    }
  /** Each step takes back one change, newest first. */
  | { kind: 'edits'; steps: { base: string; theirs: string }[] }
  | { kind: 'delete-created'; left: TreeVersion }
  | {
      kind: 'restore-path'
      restore: TreeVersion
      renamed?: { location: RevertLocation; left: TreeVersion }
    }
)

export type RefusedRevertFile = { path: string; refused: FileOutcomeReason | undefined }

export type PreparedRevertTarget = RevertFile | RefusedRevertFile

export const isRevertFile = (target: PreparedRevertTarget): target is RevertFile =>
  !('refused' in target)

export function locationsOfRevertFile(file: RevertFile): RevertLocation[] {
  return file.kind === 'restore-path' && file.renamed
    ? [file.location, file.renamed.location]
    : [file.location]
}

const PATCH_MAX_BYTES = REVERT_MAX_FILE_BYTES * 4

type Wanted = { path: string; kind: TurnRevertTarget['kind'] | 'mixed'; hunkIds: Set<string> }

/** One entry per path: hunk targets for a file add up, and two kinds for it cancel both. */
function byPath(targets: readonly TurnRevertTarget[]): Wanted[] {
  const wanted = new Map<string, Wanted>()
  for (const target of targets) {
    const entry = wanted.get(target.path) ?? {
      path: target.path,
      kind: target.kind,
      hunkIds: new Set<string>()
    }
    if (entry.kind !== target.kind) {
      entry.kind = 'mixed'
    }
    for (const id of target.kind === 'hunks' ? target.hunkIds : []) {
      entry.hunkIds.add(id)
    }
    wanted.set(target.path, entry)
  }
  return [...wanted.values()]
}

const REVERTS: Readonly<Record<TurnChangesFile['status'], TurnRevertTarget['kind']>> = {
  modified: 'hunks',
  added: 'delete-created',
  deleted: 'restore-path',
  renamed: 'restore-path'
}

export async function prepareRevertTargets(
  source: TurnRevertSource,
  targets: readonly TurnRevertTarget[],
  onError: (path: string, error: unknown) => void
): Promise<PreparedRevertTarget[]> {
  const prepared: PreparedRevertTarget[] = []
  // two names a disk may treat as one file
  const claimed = new Set<string>()
  for (const wanted of byPath(targets)) {
    const refuse = (refused?: FileOutcomeReason): RefusedRevertFile => ({
      path: wanted.path,
      refused
    })
    const next = await prepareOne(source, wanted, refuse).catch((error: unknown) => {
      onError(wanted.path, error)
      return refuse()
    })
    if (!isRevertFile(next)) {
      prepared.push(next)
      continue
    }
    const names = locationsOfRevertFile(next).map((location) =>
      location.absolute.normalize('NFC').toLowerCase()
    )
    if (names.some((name) => claimed.has(name))) {
      prepared.push(refuse())
      continue
    }
    names.forEach((name) => claimed.add(name))
    prepared.push(next)
  }
  return prepared
}

async function prepareOne(
  source: TurnRevertSource,
  wanted: Wanted,
  refuse: (reason?: FileOutcomeReason) => RefusedRevertFile
): Promise<PreparedRevertTarget> {
  const file = source.files.find((entry) => entry.path === wanted.path)
  if (!file || REVERTS[file.status] !== wanted.kind) {
    return refuse()
  }
  const { path, oldPath } = file
  // containment comes before anything else is done with a path
  const location = await locateRevertFile(source.folder, path)
  const oldLocation =
    oldPath === undefined ? undefined : await locateRevertFile(source.folder, oldPath)
  if (!location || oldLocation === null) {
    return refuse('unsupported')
  }
  for (const name of [path, ...(oldPath === undefined ? [] : [oldPath])]) {
    if (await hasContentFilter(source.folder, name)) {
      return refuse('unsupported')
    }
  }
  const version = async (tree: string, name: string) => {
    const found = await readTreeVersion(source.folder, tree, source.prefix, name)
    return found && decodeRevertText(found.stored) !== null ? found : null
  }
  if (wanted.kind === 'delete-created') {
    const left = await version(source.toTree, path)
    return left ? { path, location, kind: 'delete-created', left } : refuse('unsupported')
  }
  if (wanted.kind === 'restore-path') {
    const restore = await version(source.fromTree, oldPath ?? path)
    if (!restore) {
      return refuse('unsupported')
    }
    if (!oldLocation) {
      return { path, location, kind: 'restore-path', restore }
    }
    const left = await version(source.toTree, path)
    return left
      ? {
          path,
          location: oldLocation,
          kind: 'restore-path',
          restore,
          renamed: { location, left }
        }
      : refuse('unsupported')
  }
  const [from, to] = [await version(source.fromTree, path), await version(source.toTree, path)]
  if (!from || !to) {
    return refuse('unsupported')
  }
  const read = await readTurnFilePatch({
    directory: source.folder,
    fromTree: source.fromTree,
    toTree: source.toTree,
    path,
    maxBytes: PATCH_MAX_BYTES
  })
  const hunks = parseUnifiedPatchHunks(path, read.patch, { truncated: read.truncated })
  const picked = hunks.filter((hunk) => hunk.complete && wanted.hunkIds.has(hunk.id))
  // an id this patch does not have means the client saw something else
  if (new Set(picked.map((hunk) => hunk.id)).size !== wanted.hunkIds.size) {
    return refuse()
  }
  const base = to.stored.toString('utf8')
  const theirs = removePatchHunks(base, picked)
  return theirs === null
    ? refuse()
    : {
        path,
        location,
        kind: 'hunks',
        base,
        theirs,
        hunkIds: [...wanted.hunkIds],
        allHunkIds: hunks.map((hunk) => hunk.id)
      }
}
