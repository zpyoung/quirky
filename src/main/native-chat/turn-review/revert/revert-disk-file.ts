// Reading a file for a revert, and changing it only while it still holds what was read. No version
// that was not read is ever destroyed, even one saved while a change is being made.

import { randomUUID } from 'node:crypto'
import type { BigIntStats } from 'node:fs'
import { chmod, link, lstat, mkdir, rename, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { isDefinitiveAbsence } from '../../../../shared/definitive-filesystem-absence'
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
import { isStillAtRevertLocation, type RevertLocation } from './revert-path-guard'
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
 *  `displaced`: a version moved off the path could not go back, and is kept under that name. */
export type DiskChangeResult = 'done' | 'changed' | 'taken' | { displaced: string }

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
      switch (change.kind) {
        case 'replace':
          return replaceFile(file, staged, change.before, change.after)
        case 'remove':
          return removeFile(file, `${staged}-held`, change.before)
        case 'create':
          return createFile(file.absolute, staged, change)
      }
    },
    () => 'changed'
  )
}

const isAbsent = (path: string): Promise<boolean> =>
  lstat(path).then(() => false, isDefinitiveAbsence)

/** Returns a moved file to its path, leaving anything that has appeared there since. */
async function putBack(held: string, path: string): Promise<boolean> {
  try {
    // a hard link of a symbolic link may name its target, and a folder takes none
    if ((await lstat(held)).isFile()) {
      await link(held, path)
      await rm(held, { force: true }).catch(() => undefined)
      return true
    }
  } catch (error) {
    if (errorCode(error) === 'EEXIST') {
      return false
    }
  }
  // no second name to be had, so a rename, which is only safe onto nothing
  return (
    (await isAbsent(path)) &&
    rename(held, path).then(
      () => true,
      () => false
    )
  )
}

/** Moves the file to `held` and judges what actually came away, so a save made at any moment is
 *  seen. `done` leaves the version that was read at `held` for the caller to finish with. */
async function moveAside(path: string, held: string, before: Buffer): Promise<DiskChangeResult> {
  try {
    await renameDurable(path, held)
  } catch (error) {
    if (errorCode(error) === 'ENOENT') {
      return 'changed'
    }
    throw error
  }
  if (holds(await readDiskFile(held), before)) {
    return 'done'
  }
  return (await putBack(held, path)) ? 'changed' : { displaced: held }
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
    await writeTempFileDurable(staged, after, current.mode)
    await chmod(staged, current.mode)
    // where nothing can be linked into place, the old file is never moved
    await link(staged, probe)
    const moved = await moveAside(path, held, before)
    if (moved !== 'done') {
      return moved
    }
    try {
      // a link, unlike a rename, refuses a path something else now holds
      await link(staged, path)
    } catch (error) {
      if (await putBack(held, path)) {
        throw error
      }
      if (await isAbsent(path)) {
        return { displaced: held }
      }
      // the newer file stays, and `held` is only the version that was read
      await rm(held, { force: true }).catch(() => undefined)
      return 'changed'
    }
    syncDirectoryDurablySync(dirname(path))
    await rm(held, { force: true }).catch(() => undefined)
    return 'done'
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
  const moved = await moveAside(file.absolute, held, before)
  if (moved === 'done') {
    await rm(held, { force: true }).catch(() => undefined)
  }
  return moved
}

async function createFile(
  path: string,
  staged: string,
  change: Extract<DiskChange, { kind: 'create' }>
): Promise<DiskChangeResult> {
  try {
    await mkdir(dirname(path), { recursive: true })
  } catch (error) {
    if (errorCode(error) === 'ENOTDIR' || errorCode(error) === 'EEXIST') {
      return 'taken'
    }
    throw error
  }
  try {
    await writeTempFileDurable(staged, change.after, change.mode)
    if (change.exactMode) {
      await chmod(staged, change.mode)
    }
    // a link, unlike a rename, refuses a path something else now holds
    await link(staged, path)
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
