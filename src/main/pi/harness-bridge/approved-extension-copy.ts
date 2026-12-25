// The approved extension's code, kept where only Quirky writes. Pi reads its `-e` file when it
// starts and again on every reload, so it is given this copy, never the plugin's own file.

import { createHash, randomUUID } from 'node:crypto'
import {
  closeSync,
  constants,
  fchmodSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { join } from 'node:path'

const FOLDER = 'harness-extensions'

export type ApprovedExtensionCopy = {
  /** Absolute: what Pi is given as `-e`. */
  path: string
  sha256: string
}

export function extensionDigest(content: Buffer): string {
  return createHash('sha256').update(content).digest('hex')
}

/** Reads the copy through one descriptor that refuses a link, and compares what it read. */
export function holdsApprovedCode({ path, sha256 }: ApprovedExtensionCopy): boolean {
  let descriptor: number
  try {
    descriptor = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW)
  } catch {
    return false
  }
  try {
    return fstatSync(descriptor).isFile() && extensionDigest(readFileSync(descriptor)) === sha256
  } catch {
    return false
  } finally {
    closeSync(descriptor)
  }
}

function privateFolder(stateDirectory: string): string {
  const folder = join(stateDirectory, FOLDER)
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  const stats = lstatSync(folder)
  const uid = process.getuid?.()
  if (
    !stats.isDirectory() ||
    (stats.mode & 0o077) !== 0 ||
    (uid !== undefined && stats.uid !== uid)
  ) {
    throw new Error('The folder for harness extensions is not private to this user')
  }
  return folder
}

/** Writes `content` under its own digest, or keeps the copy that already holds it. Chats started
 *  on another build keep theirs. Throws when `content` isn't the approved code. */
export function keepApprovedExtension(
  stateDirectory: string,
  content: Buffer,
  sha256: string
): ApprovedExtensionCopy {
  if (extensionDigest(content) !== sha256) {
    throw new Error('The harness extension changed after it was approved')
  }
  const folder = privateFolder(stateDirectory)
  const copy = { path: join(folder, `${sha256}.mjs`), sha256 }
  if (holdsApprovedCode(copy)) {
    return copy
  }
  const staged = join(folder, `.${randomUUID()}`)
  try {
    const descriptor = openSync(staged, 'wx', 0o600)
    try {
      writeFileSync(descriptor, content)
      fsyncSync(descriptor)
      fchmodSync(descriptor, 0o400)
    } finally {
      closeSync(descriptor)
    }
    renameSync(staged, copy.path)
  } finally {
    rmSync(staged, { force: true })
  }
  if (!holdsApprovedCode(copy)) {
    throw new Error('The harness extension could not be copied intact')
  }
  return copy
}
