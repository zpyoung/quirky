// Writing a set of files so that either all of it stands or none of it does, across an exit too: a
// copy of what each file held is kept first, and only a file that still holds what was written is put
// back. Loops' restores and Undo share it.

import { createHash } from 'node:crypto'
import { readdir, rm } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { applyDiskChange, readRevertFile, type DiskChange, type DiskFile } from './revert-disk-file'
import { locateRevertFile, type RevertLocation } from './revert-path-guard'

const REVERT_LEFTOVER = /^\.quirky-revert-[0-9a-f-]{36}(-held|-link|-ours)?$/
const DEFAULT_FILE_MODE = 0o644

/** One file's change by content; null is no file. */
export type BackedUpChange = {
  path: string
  before: { sha256: string; mode: number } | null
  after: { sha256: string; mode: number } | null
}

/** The kept copy with this name, or null when it is gone or damaged. */
export type ReadBackup = (sha256: string) => Promise<Buffer | null>

export type BackedUpWrite =
  | { state: 'written' }
  | {
      state: 'put-back'
      /** The file that stopped it, and why. */
      path: string
      why: string
      /** Files someone has changed since, left as they are. */
      differs: string[]
      /** Copies of a save that now stands under another name. */
      displaced: string[]
    }

/** The name of a kept copy. */
export const sha256OfBackup = (bytes: Buffer): string =>
  createHash('sha256').update(bytes).digest('hex')

const heldBy = (file: DiskFile): string | null =>
  file.kind === 'file' ? sha256OfBackup(file.bytes) : null

/** What to store about a change before it is written. `save` keeps a copy and names it. */
export async function backedUpChange(
  change: DiskChange,
  save: (bytes: Buffer) => string | Promise<string>
): Promise<BackedUpChange> {
  const disk = await readRevertFile(change.file)
  const mode = disk.kind === 'file' ? disk.mode : 'mode' in change ? change.mode : DEFAULT_FILE_MODE
  return {
    path: change.file.path,
    before: change.kind === 'create' ? null : { sha256: await save(change.before), mode },
    after: change.kind === 'remove' ? null : { sha256: sha256OfBackup(change.after), mode }
  }
}

/** Removes copies an interrupted write left beside a file, only where a saved copy matches them. */
async function clearLeftovers(folder: string, known: ReadonlySet<string>): Promise<void> {
  for (const name of await readdir(folder).catch(() => [])) {
    if (!REVERT_LEFTOVER.test(name)) {
      continue
    }
    const location = await locateRevertFile(folder, name)
    const held = location && heldBy(await readRevertFile(location))
    if (location && held && known.has(held)) {
      await rm(location.absolute, { force: true })
    }
  }
}

/** What takes `file` back to before the change; `done` when it is there, `differs` when not ours. */
function undoOf(
  file: RevertLocation,
  disk: DiskFile,
  { before, after }: BackedUpChange,
  saved: Buffer | null
): DiskChange | 'done' | 'differs' {
  const held = heldBy(disk)
  if (before === null ? disk.kind === 'missing' : held === before.sha256) {
    return 'done'
  }
  if (before && saved && disk.kind === 'missing') {
    return { kind: 'create', file, after: saved, mode: before.mode, exactMode: true }
  }
  if (disk.kind !== 'file' || after === null || held !== after.sha256) {
    return 'differs'
  }
  if (before === null) {
    return { kind: 'remove', file, before: disk.bytes, mode: disk.mode }
  }
  return saved ? { kind: 'replace', file, before: disk.bytes, after: saved } : 'differs'
}

/**
 * Puts back every file of a change that did not finish, but only one that still holds exactly what
 * was written, or that was moved away. Returns the files someone has changed since; those are left
 * alone, and what they held before stays in its kept copy.
 */
export async function putBackChanges(
  root: string,
  changes: readonly BackedUpChange[],
  read: ReadBackup
): Promise<string[]> {
  const differs: string[] = []
  for (const change of changes.toReversed()) {
    const file = await locateRevertFile(root, change.path)
    if (!file) {
      differs.push(change.path)
      continue
    }
    const saved = change.before && (await read(change.before.sha256))
    const undo = undoOf(file, await readRevertFile(file), change, saved)
    const result = typeof undo === 'string' ? undo : await applyDiskChange(undo).catch(() => null)
    if (result !== 'done') {
      differs.push(change.path)
    }
    const known = [change.before, change.after].flatMap((side) => side?.sha256 ?? [])
    await clearLeftovers(dirname(file.absolute), new Set(known))
  }
  return differs.sort()
}

/**
 * Writes `changes`, each only where the file still holds what it was read with; anything else puts
 * every file back. `recorded` is what `backedUpChange` made of them, stored before this is called.
 */
export async function writeBackedUpChanges(
  root: string,
  changes: readonly DiskChange[],
  recorded: readonly BackedUpChange[],
  read: ReadBackup
): Promise<BackedUpWrite> {
  for (const [index, change] of changes.entries()) {
    const { path } = change.file
    const putBack = async (
      why: string,
      touched: number,
      displaced: string[] = []
    ): Promise<BackedUpWrite> => {
      const differs = await putBackChanges(root, recorded.slice(0, touched), read)
      return { state: 'put-back', path, why, differs, displaced }
    }
    try {
      const result = await applyDiskChange(change)
      if (result === 'done') {
        continue
      }
      return typeof result === 'string'
        ? await putBack('it changed before it could be written', index)
        : await putBack(
            `it changed while it was written; what it held is kept as ${result.displaced.join(', ')}`,
            index,
            result.displaced.map((held) => join(dirname(path), basename(held)))
          )
    } catch (error) {
      // a write that failed half-way may already have moved the file, so it is put back too
      const why = error instanceof Error ? error.message : String(error)
      return putBack(why, index + 1)
    }
  }
  return { state: 'written' }
}
