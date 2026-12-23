// Reading a file for a revert, and changing it only while it still holds what was read. Every
// change leaves the path holding one whole version or the other.

import { randomUUID } from 'node:crypto'
import { chmod, link, lstat, mkdir, rename, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { writeTempFileDurable, renameDurable } from '../../../durable-file-write'
import { runSerializedLocalFileWrite } from '../../../ipc/filesystem/local-disk-write-precondition'
import {
  FileTooLargeError,
  openLocalRegularFile,
  readLocalFileBounded
} from '../../../ipc/filesystem/local-regular-file-read'
import { locateRevertFile, type RevertLocation } from './revert-path-guard'
import { REVERT_MAX_FILE_BYTES } from './turn-tree-version'

export type DiskFile =
  | { kind: 'missing' }
  | { kind: 'file'; bytes: Buffer; mode: number }
  | { kind: 'too-large' }
  /** A folder, a link, a special file or one that cannot be read. */
  | { kind: 'other' }

export type DiskChange =
  | { kind: 'replace'; file: RevertLocation; before: Buffer; after: Buffer }
  | { kind: 'remove'; file: RevertLocation; before: Buffer; mode: number }
  /** `exactMode` false leaves `mode` to the umask, as a checkout does. */
  | { kind: 'create'; file: RevertLocation; after: Buffer; mode: number; exactMode: boolean }

/** `changed`: the file no longer holds what was read. `taken`: something is at the new path. */
export type DiskChangeResult = 'done' | 'changed' | 'taken'

const errorCode = (error: unknown): unknown =>
  typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined

export async function readDiskFile(path: string): Promise<DiskFile> {
  try {
    if (!(await lstat(path)).isFile()) {
      return { kind: 'other' }
    }
    const { handle, stats } = await openLocalRegularFile(path)
    try {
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

export function sameDiskFile(a: DiskFile, b: DiskFile): boolean {
  if (a.kind === 'file' && b.kind === 'file') {
    return a.mode === b.mode && a.bytes.equals(b.bytes)
  }
  return a.kind === b.kind
}

async function holds(path: string, bytes: Buffer): Promise<boolean> {
  const now = await readDiskFile(path)
  return now.kind === 'file' && now.bytes.equals(bytes)
}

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
  const { absolute, folder, path } = change.file
  return runSerializedLocalFileWrite<DiskChangeResult>(
    absolute,
    async () => {
      if (!(await locateRevertFile(folder, path))) {
        return 'changed'
      }
      // short, so a file name near the length limit still has room beside it
      const staged = join(dirname(absolute), `.quirky-revert-${randomUUID()}`)
      switch (change.kind) {
        case 'replace':
          return replaceFile(absolute, staged, change.before, change.after)
        case 'remove':
          return removeFile(absolute, staged, change.before)
        case 'create':
          return createFile(absolute, staged, change)
      }
    },
    () => 'changed'
  )
}

async function replaceFile(
  path: string,
  staged: string,
  before: Buffer,
  after: Buffer
): Promise<DiskChangeResult> {
  const current = await readDiskFile(path)
  if (current.kind !== 'file' || !current.bytes.equals(before)) {
    return 'changed'
  }
  const held = `${staged}-held`
  let keepHeld = false
  try {
    await writeTempFileDurable(staged, after, current.mode)
    await chmod(staged, current.mode)
    // a second name for the old file, so a write landing in it during the swap is not lost
    const linked = await link(path, held).then(
      () => true,
      () => false
    )
    await renameDurable(staged, path)
    if (linked && !(await holds(held, before))) {
      if (await holds(path, after)) {
        await rename(held, path)
      } else {
        keepHeld = true
      }
      return 'changed'
    }
    return 'done'
  } finally {
    await rm(staged, { force: true }).catch(() => undefined)
    if (!keepHeld) {
      await rm(held, { force: true }).catch(() => undefined)
    }
  }
}

async function removeFile(path: string, held: string, before: Buffer): Promise<DiskChangeResult> {
  if (!(await holds(path, before))) {
    return 'changed'
  }
  await rename(path, held)
  if (await holds(held, before)) {
    await rm(held, { force: true }).catch(() => undefined)
    return 'done'
  }
  // never over a newer file: when one is there, the held one stays beside it
  await link(held, path).then(
    () => rm(held, { force: true }),
    () => undefined
  )
  return 'changed'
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
