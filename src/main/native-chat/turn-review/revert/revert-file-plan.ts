// What a revert would do to one file, given what is on disk and in open windows right now.
// Nothing here writes.

import type { FileOutcomeReason } from '../../../../shared/turn-changes-review'
import type { DiskChange, DiskFile } from './revert-disk-file'
import type { RevertLocation } from './revert-path-guard'
import { decodeRevertText, inFormOf, withoutByteOrderMark } from './revert-text-form'
import { threeWayMerge, type ThreeWayMerge } from './three-way-merge'
import type { RevertFile } from './turn-revert-targets'
import type { TreeVersion } from './turn-tree-version'

export type UnsavedText = { clientId: string; text: string }

/** What a window holding `expected` should hold instead. */
export type UnsavedTextUpdate = UnsavedText & { location: RevertLocation; expected: string }

export type RevertFilePlan =
  | { state: 'left-alone'; reason?: FileOutcomeReason; current?: string }
  | { state: 'reverted'; changes: DiskChange[]; updates: UnsavedTextUpdate[] }

export type RevertFileState = {
  disk: (location: RevertLocation) => DiskFile
  unsaved: (location: RevertLocation) => readonly UnsavedText[]
}

const leftAlone = (reason?: FileOutcomeReason, current?: string): RevertFilePlan => ({
  state: 'left-alone',
  ...(reason ? { reason } : {}),
  ...(current === undefined ? {} : { current })
})

const holdsVersion = (disk: DiskFile, version: TreeVersion): boolean =>
  disk.kind === 'file' &&
  (disk.bytes.equals(version.stored) || disk.bytes.equals(version.checkedOut))

/** An editor may drop the byte order mark; any other difference is the person's typing. */
function typedOver(texts: readonly UnsavedText[], version: TreeVersion): boolean {
  const held = [version.stored, version.checkedOut].map((bytes) =>
    withoutByteOrderMark(bytes.toString('utf8'))
  )
  return texts.some(({ text }) => !held.includes(withoutByteOrderMark(text)))
}

const unchanged = (texts: readonly UnsavedText[], location: RevertLocation): UnsavedTextUpdate[] =>
  texts.map(({ clientId, text }) => ({ clientId, location, expected: text, text }))

export async function planRevertFile(
  file: RevertFile,
  state: RevertFileState
): Promise<RevertFilePlan> {
  switch (file.kind) {
    case 'hunks':
      return planMerge(file.location, [file], state)
    case 'edits':
      return planMerge(file.location, file.steps, state)
    case 'delete-created':
      return planDelete(file, state)
    case 'restore-path':
      return planRestore(file, state)
  }
}

async function planMerge(
  location: RevertLocation,
  steps: readonly { base: string; theirs: string }[],
  { disk, unsaved }: RevertFileState
): Promise<RevertFilePlan> {
  const now = disk(location)
  if (now.kind !== 'file') {
    return leftAlone(now.kind === 'missing' ? 'changed-since' : 'unsupported')
  }
  const ours = decodeRevertText(now.bytes)
  if (ours === null) {
    return leftAlone('unsupported')
  }
  const merge = async (text: string): Promise<ThreeWayMerge> => {
    let merged = text
    for (const { base, theirs } of steps) {
      const sides = inFormOf(merged, base, theirs)
      const step = await threeWayMerge(merged, sides.base, sides.theirs)
      if (step.conflict) {
        return step
      }
      merged = step.text
    }
    return { conflict: false, text: merged }
  }
  const onDisk = await merge(ours)
  if (onDisk.conflict) {
    return leftAlone('overlap', onDisk.around)
  }
  const updates: UnsavedTextUpdate[] = []
  for (const { clientId, text } of unsaved(location)) {
    const typed = await merge(text)
    if (typed.conflict) {
      return leftAlone('unsaved-overlap')
    }
    updates.push({ clientId, location, expected: text, text: typed.text })
  }
  const after = Buffer.from(onDisk.text, 'utf8')
  if (!after.equals(now.bytes)) {
    return {
      state: 'reverted',
      changes: [{ kind: 'replace', file: location, before: now.bytes, after }],
      updates
    }
  }
  // the file is already reverted, but a window would save the change back
  return updates.some((update) => update.text !== update.expected)
    ? leftAlone('unsaved-overlap')
    : { state: 'reverted', changes: [], updates: [] }
}

function planDelete(
  file: Extract<RevertFile, { kind: 'delete-created' }>,
  { disk, unsaved }: RevertFileState
): RevertFilePlan {
  const { location, left } = file
  const now = disk(location)
  if (now.kind !== 'missing' && !holdsVersion(now, left)) {
    return leftAlone('changed-since')
  }
  const texts = unsaved(location)
  if (typedOver(texts, left)) {
    return leftAlone('unsaved-overlap')
  }
  return now.kind === 'file'
    ? {
        state: 'reverted',
        changes: [{ kind: 'remove', file: location, before: now.bytes, mode: now.mode }],
        updates: unchanged(texts, location)
      }
    : { state: 'reverted', changes: [], updates: [] }
}

/** The renamed file's mode, with the executable bit it had before the turn. */
function modeBeforeRename(current: number, before: TreeVersion, left: TreeVersion): number {
  if (before.executable === left.executable) {
    return current
  }
  // whoever may read it may run it
  return before.executable ? current | ((current & 0o444) >> 2) : current & ~0o111
}

/** Brings the old path back and, for a rename, takes the new one away; both or neither. */
function planRestore(
  file: Extract<RevertFile, { kind: 'restore-path' }>,
  { disk, unsaved }: RevertFileState
): RevertFilePlan {
  const { location, restore, renamed } = file
  const old = disk(location)
  const moved = renamed && disk(renamed.location)
  const restored = holdsVersion(old, restore) && (!moved || moved.kind === 'missing')
  if (old.kind !== 'missing' && !restored) {
    return leftAlone('path-taken')
  }
  if (renamed && !restored && !holdsVersion(moved!, renamed.left)) {
    return leftAlone('changed-since')
  }
  const texts = unsaved(location)
  const movedTexts = renamed ? unsaved(renamed.location) : []
  if (typedOver(texts, restore) || (renamed && typedOver(movedTexts, renamed.left))) {
    return leftAlone('unsaved-overlap')
  }
  if (restored) {
    return { state: 'reverted', changes: [], updates: [] }
  }
  // a renamed file has a mode to keep; a deleted one gets what a checkout would give it
  const permissions =
    renamed && moved?.kind === 'file'
      ? { mode: modeBeforeRename(moved.mode, restore, renamed.left), exactMode: true }
      : { mode: restore.executable ? 0o777 : 0o666, exactMode: false }
  const changes: DiskChange[] = [
    { kind: 'create', file: location, after: restore.checkedOut, ...permissions }
  ]
  // the old path is written first, so no moment has the content at neither
  if (renamed && moved?.kind === 'file') {
    changes.push({ kind: 'remove', file: renamed.location, before: moved.bytes, mode: moved.mode })
  }
  return {
    state: 'reverted',
    changes,
    updates: [
      ...unchanged(texts, location),
      ...(renamed ? unchanged(movedTexts, renamed.location) : [])
    ]
  }
}
