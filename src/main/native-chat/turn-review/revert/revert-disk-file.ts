// Reading a file for a revert, and changing it only while it still holds what was read. Nothing at a
// path is ever replaced, and a moved file is deleted only while it still holds what was read.

import { randomUUID } from 'node:crypto'
import type { BigIntStats } from 'node:fs'
import { chmod, link, lstat, mkdir, readlink, rename, rm, symlink } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import {
  renameDurable,
  syncDirectoryDurablySync,
  writeTempFileDurable
} from '../../../durable-file-write'
import { runSerializedLocalFileWrite } from '../../../ipc/filesystem/local-disk-write-precondition'
import {
  FileTooLargeError,
  openLocalRegularFile,
  readLocalFileBounded
} from '../../../ipc/filesystem/local-regular-file-read'
import {
  isRevertParentInPlace,
  isStillAtRevertLocation,
  type RevertLocation
} from './revert-path-guard'
import { REVERT_MAX_FILE_BYTES } from './turn-tree-version'

export type DiskFile =
  | { kind: 'missing' }
  | { kind: 'file'; bytes: Buffer; mode: number }
  | { kind: 'too-large' }
  /** A folder, a link, a special file, one outside the folder or one that cannot be read. */
  | { kind: 'other' }

export type DiskChange =
  | { kind: 'replace'; file: RevertLocation; before: Buffer; after: Buffer }
  | { kind: 'remove'; file: RevertLocation; before: Buffer; mode: number }
  /** `exactMode` false leaves `mode` to the umask, as a checkout does. */
  | { kind: 'create'; file: RevertLocation; after: Buffer; mode: number; exactMode: boolean }

/** `changed`: the file no longer holds what was read. `taken`: something is at the new path.
 *  `displaced`: what was moved off the path could not go back, and is kept under these names. */
export type DiskChangeResult = 'done' | 'changed' | 'taken' | { displaced: string[] }

const errorCode = (error: unknown): unknown =>
  typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined

async function readDiskFile(
  path: string,
  accepts?: (opened: BigIntStats) => Promise<boolean>
): Promise<DiskFile> {
  try {
    if (!(await lstat(path)).isFile()) {
      return { kind: 'other' }
    }
    const { handle, stats } = await openLocalRegularFile(path)
    try {
      if (accepts && !(await accepts(await handle.stat({ bigint: true })))) {
        return { kind: 'other' }
      }
      const bytes = await readLocalFileBounded(handle, REVERT_MAX_FILE_BYTES, stats.size)
      return { kind: 'file', bytes, mode: stats.mode & 0o7777 }
    } finally {
      await handle.close()
    }
  } catch (error) {
    if (error instanceof FileTooLargeError) {
      return { kind: 'too-large' }
    }
    return errorCode(error) === 'ENOENT' ? { kind: 'missing' } : { kind: 'other' }
  }
}

/** Reads a file of the turn's folder; nothing is returned from a path that has left it. */
export async function readRevertFile(file: RevertLocation): Promise<DiskFile> {
  if (!(await isStillAtRevertLocation(file))) {
    return { kind: 'other' }
  }
  const read = await readDiskFile(file.absolute, (opened) => isStillAtRevertLocation(file, opened))
  // a link swapped in since the check can hide the file, so absence has to be proven too
  return read.kind === 'missing' && !(await isStillAtRevertLocation(file))
    ? { kind: 'other' }
    : read
}

export function sameDiskFile(a: DiskFile, b: DiskFile): boolean {
  if (a.kind === 'file' && b.kind === 'file') {
    return a.mode === b.mode && a.bytes.equals(b.bytes)
  }
  return a.kind === b.kind
}

const holds = (file: DiskFile, bytes: Buffer): boolean =>
  file.kind === 'file' && file.bytes.equals(bytes)

/** The change that takes `change` back, for one that was applied. */
export function undoOfDiskChange(change: DiskChange): DiskChange {
  switch (change.kind) {
    case 'replace':
      return { ...change, before: change.after, after: change.before }
    case 'remove':
      return {
        kind: 'create',
        file: change.file,
        after: change.before,
        mode: change.mode,
        exactMode: true
      }
    case 'create':
      return { kind: 'remove', file: change.file, before: change.after, mode: change.mode }
  }
}

/** Throws when the disk refuses the write; the path then still holds what it did. */
export async function applyDiskChange(change: DiskChange): Promise<DiskChangeResult> {
  const { file } = change
  return runSerializedLocalFileWrite<DiskChangeResult>(
    file.absolute,
    async () => {
      if (!(await isStillAtRevertLocation(file))) {
        return 'changed'
      }
      // short, so a file name near the length limit still has room beside it
      const staged = join(dirname(file.absolute), `.quirky-revert-${randomUUID()}`)
      try {
        switch (change.kind) {
          case 'replace':
            return await replaceFile(file, staged, change.before, change.after)
          case 'remove':
            return await removeFile(file, `${staged}-held`, change.before)
          case 'create':
            return await createFile(file, staged, change)
        }
      } catch (error) {
        if (error instanceof FolderSwapped) {
          return 'changed'
        }
        throw error
      }
    },
    () => 'changed'
  )
}

class FolderSwapped extends Error {}

/** Called right before each step that creates, moves or links something at or beside the path. The
 *  instant between the two stays open: Node cannot hold a folder and work inside it. */
async function requireRealFolders(file: RevertLocation): Promise<void> {
  if (!(await isRevertParentInPlace(file))) {
    throw new FolderSwapped()
  }
}

const isOccupied = (path: string): Promise<boolean> =>
  lstat(path).then(
    () => true,
    () => false
  )

/** Returns what was moved off the path, only by a step that refuses to replace anything there.
 *  False leaves it under `held`. */
async function putBack(file: RevertLocation, held: string): Promise<boolean> {
  const path = file.absolute
  try {
    const entry = await lstat(held)
    const target = entry.isSymbolicLink() ? await readlink(held) : null
    await requireRealFolders(file)
    if (target !== null) {
      // a hard link of a symbolic link may name its target instead
      await symlink(target, path)
    } else if (entry.isFile()) {
      await link(held, path)
    } else if (entry.isDirectory()) {
      // a rename replaces neither a file nor a folder with anything in it
      await rename(held, path)
      return true
    } else {
      return false
    }
  } catch {
    return false
  }
  await rm(held, { force: true }).catch(() => undefined)
  return true
}

/** Deletes a moved file only while it still holds `expected`; false keeps it. */
async function discard(file: RevertLocation, held: string, expected: Buffer): Promise<boolean> {
  if (!(await isRevertParentInPlace(file))) {
    return false
  }
  const now = await readDiskFile(held)
  // a folder swapped since the check can hide the file, so absence has to be proven again
  if (!(now.kind === 'missing' ? await isRevertParentInPlace(file) : holds(now, expected))) {
    return false
  }
  // a write landing after that read is lost: nothing can check and delete in one step
  await rm(held, { force: true }).catch(() => undefined)
  return true
}

/** Moves the file to `held` and judges what actually came away, so a save made at any moment is
 *  seen. `done` leaves the version that was read at `held` for the caller to finish with. */
async function moveAside(
  file: RevertLocation,
  held: string,
  before: Buffer
): Promise<DiskChangeResult> {
  await requireRealFolders(file)
  try {
    await renameDurable(file.absolute, held)
  } catch (error) {
    if (errorCode(error) === 'ENOENT') {
      return 'changed'
    }
    throw error
  }
  if (holds(await readDiskFile(held), before)) {
    return 'done'
  }
  return (await putBack(file, held)) ? 'changed' : { displaced: [held] }
}

/** For a file written to after `ours` took its place: gives it the path back where ours still
 *  stands untouched, and names whatever has to stay under another name. */
async function giveBack(
  file: RevertLocation,
  held: string,
  ours: Buffer,
  aside: string
): Promise<DiskChangeResult> {
  // whatever fails here, what was written is still under `held` and has to be named
  const moved = await moveAside(file, aside, ours).catch(() => 'changed' as const)
  const kept = (await putBack(file, held)) ? [] : [held]
  if (moved === 'done') {
    if (!(await discard(file, aside, ours))) {
      kept.push(aside)
    }
  } else if (typeof moved !== 'string') {
    kept.push(...moved.displaced)
  }
  return kept.length === 0 ? 'changed' : { displaced: kept }
}

async function writeStaged(
  file: RevertLocation,
  staged: string,
  bytes: Buffer,
  mode: number,
  exactMode: boolean
): Promise<void> {
  await requireRealFolders(file)
  await writeTempFileDurable(staged, bytes, mode)
  if (exactMode) {
    await requireRealFolders(file)
    await chmod(staged, mode)
  }
}

// the path is empty between the two steps, as during a checkout: nothing can swap it for another
// file and check what came away in one step here
async function replaceFile(
  file: RevertLocation,
  staged: string,
  before: Buffer,
  after: Buffer
): Promise<DiskChangeResult> {
  const path = file.absolute
  const current = await readRevertFile(file)
  if (current.kind !== 'file' || !current.bytes.equals(before)) {
    return 'changed'
  }
  const held = `${staged}-held`
  const probe = `${staged}-link`
  try {
    await writeStaged(file, staged, after, current.mode, true)
    // where nothing can be linked into place, the old file is never moved
    await requireRealFolders(file)
    await link(staged, probe)
    const moved = await moveAside(file, held, before)
    if (moved !== 'done') {
      return moved
    }
    try {
      await requireRealFolders(file)
      // a link, unlike a rename, refuses a path something else now holds
      await link(staged, path)
    } catch (error) {
      if (await putBack(file, held)) {
        throw error
      }
      // only something known to be at the path makes the held file a spare
      return (await isOccupied(path)) && (await discard(file, held, before))
        ? 'changed'
        : { displaced: [held] }
    }
    syncDirectoryDurablySync(dirname(path))
    return (await discard(file, held, before))
      ? 'done'
      : await giveBack(file, held, after, `${staged}-ours`)
  } finally {
    await rm(probe, { force: true }).catch(() => undefined)
    await rm(staged, { force: true }).catch(() => undefined)
  }
}

async function removeFile(
  file: RevertLocation,
  held: string,
  before: Buffer
): Promise<DiskChangeResult> {
  if (!holds(await readRevertFile(file), before)) {
    return 'changed'
  }
  const moved = await moveAside(file, held, before)
  if (moved !== 'done' || (await discard(file, held, before))) {
    return moved
  }
  return (await putBack(file, held)) ? 'changed' : { displaced: [held] }
}

/** Makes the missing folders above the file one at a time, each only while everything above it is
 *  a real folder. False when something else has one of their names. */
async function createParentFolders({ folder, path }: RevertLocation): Promise<boolean> {
  const parts = path.split('/')
  for (let depth = 1; depth < parts.length; depth += 1) {
    const above = parts.slice(0, depth).join('/')
    const parent = { folder, path: above, absolute: join(folder, above) }
    // the folder being made counts too, so nothing is tried on a link that took its name
    if (!(await isStillAtRevertLocation(parent))) {
      throw new FolderSwapped()
    }
    try {
      await mkdir(parent.absolute)
    } catch (error) {
      if (errorCode(error) === 'ENOTDIR') {
        return false
      }
      if (errorCode(error) !== 'EEXIST') {
        throw error
      }
      const found = await lstat(parent.absolute)
      // a link here is caught by the check before the next step
      if (!found.isDirectory() && !found.isSymbolicLink()) {
        return false
      }
    }
  }
  return true
}

async function createFile(
  file: RevertLocation,
  staged: string,
  change: Extract<DiskChange, { kind: 'create' }>
): Promise<DiskChangeResult> {
  if (!(await createParentFolders(file))) {
    return 'taken'
  }
  try {
    await writeStaged(file, staged, change.after, change.mode, change.exactMode)
    await requireRealFolders(file)
    // a link, unlike a rename, refuses a path something else now holds
    await link(staged, file.absolute)
    return 'done'
  } catch (error) {
    if (errorCode(error) === 'EEXIST') {
      return 'taken'
    }
    throw error
  } finally {
    await rm(staged, { force: true }).catch(() => undefined)
  }
}
