import { isUtf8 } from 'node:buffer'
import type { GitDiffLegacyEncoding } from '../../../shared/git-diff-legacy-encoding'
import { readFile, stat } from 'node:fs/promises'
import { isBinaryBuffer } from '../../../shared/binary-buffer'
import { isMissingGitBlobPath } from '../../../shared/git-blob-absence'
import { readGitCommandFailureStderr } from '../../../shared/git-command-failure-text'
import type { GitRuntimeOptions } from '../git-runtime-options'
import { gitReadOptionsForWorktree } from '../git-runtime-options'
import { offlineGitEnv } from '../command-runner/git-process-env'
import { gitExecFileAsyncBuffer } from '../runner'
import { isMaxBufferOverflowError } from '../max-buffer-overflow'
import { MAX_GIT_SHOW_BYTES } from './git-show-max-bytes'
import { gitReportedPath, literalPathspec } from './git-pathspec'
import { subprojectCommitText } from './submodule-gitlink-oid'
import { hasTextconvDriver, isImageOrPdfPreviewPath } from './textconv-driver'

export type GitBlobReadResult = {
  content: string
  isBinary: boolean
  exists: boolean
  legacyEncoding?: Exclude<GitDiffLegacyEncoding, 'off'>
  /**
   * The read did not complete: the blob is neither known-present nor proven
   * absent. Callers must not persist a diff built on one, because the empty side
   * it produces is indistinguishable from a genuinely new file.
   */
  failed?: boolean
  /** Past MAX_GIT_SHOW_BYTES: left unread and reported binary, so older diff readers stay safe. */
  tooLarge?: boolean
}

const TOO_LARGE_BLOB: GitBlobReadResult = {
  content: '',
  isBinary: true,
  exists: true,
  tooLarge: true
}

/**
 * How a path with a textconv driver is shown: `textconv` is the text `git diff` shows (read-only
 * sides); `checkout` is what checkout writes, so reverts into an editable side restore real bytes.
 */
export type BlobConversion = { mode: 'textconv' | 'checkout'; hasDriver: Promise<boolean> }

/** Start one driver lookup to share between both sides of a diff. */
export function blobConversion(
  worktreePath: string,
  filePath: string,
  options: GitRuntimeOptions,
  mode: BlobConversion['mode'] = 'textconv'
): BlobConversion {
  return { mode, hasDriver: hasTextconvDriver(worktreePath, filePath, options) }
}

export async function readUnstagedLeftBlob(
  worktreePath: string,
  filePath: string,
  options: GitRuntimeOptions = {},
  conversion?: BlobConversion
): Promise<GitBlobReadResult> {
  const indexBlob = await readGitBlobAtIndexPath(worktreePath, filePath, options, conversion)
  if (indexBlob.exists || indexBlob.failed) {
    return indexBlob
  }

  return readGitBlobAtOidPath(worktreePath, 'HEAD', filePath, options, conversion)
}

/** Omitting `conversion` looks up the path's driver and applies textconv. */
export function readGitBlobAtIndexPath(
  worktreePath: string,
  filePath: string,
  options: GitRuntimeOptions = {},
  conversion?: BlobConversion
): Promise<GitBlobReadResult> {
  return readGitBlob(worktreePath, undefined, filePath, options, conversion)
}

export function readGitBlobAtOidPath(
  worktreePath: string,
  oid: string,
  filePath: string,
  options: GitRuntimeOptions = {},
  conversion?: BlobConversion
): Promise<GitBlobReadResult> {
  return readGitBlob(worktreePath, oid, filePath, options, conversion)
}

export function readRawGitBlobAtOidPath(
  worktreePath: string,
  oid: string,
  filePath: string,
  options: GitRuntimeOptions
): Promise<GitBlobReadResult> {
  return readGitBlob(worktreePath, oid, filePath, options, 'raw')
}

/** For fixed commit and branch diffs: an unreadable side throws instead of showing an empty file. */
export async function readComparedBlobAtOidPath(
  worktreePath: string,
  oid: string,
  filePath: string,
  options: GitRuntimeOptions,
  conversion: BlobConversion
): Promise<GitBlobReadResult> {
  const blob = await readGitBlob(worktreePath, oid, filePath, options, conversion)
  if (!blob.failed) {
    return blob
  }
  // Gitlinks and directories have no blob; a gitlink shows its pointer as the working-tree diff does.
  const entry = await readTreeEntry(worktreePath, oid, filePath, options)
  if (entry?.type === 'commit') {
    return { content: subprojectCommitText(entry.oid), isBinary: false, exists: true }
  }
  if (entry?.type === 'tree') {
    return blob
  }
  options.signal?.throwIfAborted()
  throw new Error(`Git could not read ${filePath} at ${oid.slice(0, 7)}.`)
}

/** Runs only after a failed read. */
async function readTreeEntry(
  worktreePath: string,
  oid: string,
  filePath: string,
  options: GitRuntimeOptions
): Promise<{ type: string; oid: string } | undefined> {
  const stdout = await listPathEntry(
    worktreePath,
    oid,
    gitReportedPath(filePath, options),
    options,
    // The failed read already tried any partial-clone fetch; don't wait on the network again.
    offlineGitEnv()
  )
  // `<mode> SP <type> SP <oid> TAB <path>`
  const match = stdout?.toString('utf8').match(/^\d+ (\w+) ([0-9a-f]+)\t/)
  return match ? { type: match[1], oid: match[2] } : undefined
}

async function readGitBlob(
  worktreePath: string,
  oid: string | undefined,
  filePath: string,
  options: GitRuntimeOptions,
  conversion: BlobConversion | 'raw' | undefined
): Promise<GitBlobReadResult> {
  // A backslash is an ordinary file-name character on POSIX hosts.
  const gitPath = gitReportedPath(filePath, options)
  // Peeling reads the tree, so "path does not exist in <rev>" cannot come from a missing commit.
  const rev = oid === undefined ? undefined : `${oid}^{tree}`
  const spec = `${rev ?? ''}:${gitPath}`
  const readOptions = {
    ...gitReadOptionsForWorktree(worktreePath, options),
    maxBuffer: MAX_GIT_SHOW_BYTES
  }
  const driver =
    conversion === 'raw' ? null : (conversion ?? blobConversion(worktreePath, filePath, options))
  let raw: Buffer
  try {
    // cat-file, unlike `git show`, never treats a glob path as a pathspec that falls back to the HEAD commit.
    // The raw read also proves a blob is there: `cat-file --textconv` would print a tree listing.
    raw = (await gitExecFileAsyncBuffer(['cat-file', 'blob', '--', spec], readOptions)).stdout
  } catch (error) {
    options.signal?.throwIfAborted()
    if (isMaxBufferOverflowError(error)) {
      return TOO_LARGE_BLOB
    }
    return {
      content: '',
      isBinary: false,
      exists: false,
      failed: !(await verifyMissingBlobPath(error, worktreePath, gitPath, options, rev))
    }
  }
  if (!driver || !(await driver.hasDriver)) {
    return bufferToBlob(
      raw,
      filePath,
      conversion === 'raw' ? undefined : options.legacyDiffEncoding
    )
  }
  try {
    const { stdout } = await gitExecFileAsyncBuffer(
      ['cat-file', driver.mode === 'checkout' ? '--filters' : '--textconv', '--', spec],
      readOptions
    )
    return bufferToBlob(stdout, filePath, options.legacyDiffEncoding)
  } catch (error) {
    options.signal?.throwIfAborted()
    if (isMaxBufferOverflowError(error)) {
      return TOO_LARGE_BLOB
    }
    // A driver or filter missing from this host's PATH, or failing, must not hide the stored blob.
    return bufferToBlob(raw, filePath, options.legacyDiffEncoding)
  }
}

async function verifyMissingBlobPath(
  error: unknown,
  worktreePath: string,
  gitPath: string,
  options: GitRuntimeOptions,
  rev?: string
): Promise<boolean> {
  if (isMissingGitBlobPath(error, gitPath, rev)) {
    return true
  }
  if (
    typeof error !== 'object' ||
    error === null ||
    !('code' in error) ||
    error.code !== 128 ||
    readGitCommandFailureStderr(error)?.replace(/\r?\n$/, '') !==
      `fatal: Not a valid object name ${rev ?? ''}:${gitPath}` ||
    options.signal?.aborted
  ) {
    return false
  }
  // Older cat-file omits path diagnostics; only an empty successful listing proves absence.
  return (await listPathEntry(worktreePath, rev, gitPath, options))?.length === 0
}

/** The index entry (no `rev`) or tree entry at `gitPath`; undefined when Git could not list it. */
async function listPathEntry(
  worktreePath: string,
  rev: string | undefined,
  gitPath: string,
  options: GitRuntimeOptions,
  env?: NodeJS.ProcessEnv
): Promise<Buffer | undefined> {
  if (rev?.startsWith('-')) {
    return undefined
  }
  const pathspec = literalPathspec(gitPath, options)
  try {
    const { stdout } = await gitExecFileAsyncBuffer(
      rev === undefined
        ? ['ls-files', '--stage', '-z', '--', pathspec]
        : ['ls-tree', '-z', rev, '--', pathspec],
      {
        ...gitReadOptionsForWorktree(worktreePath, options),
        ...(env ? { env } : {}),
        maxBuffer: MAX_GIT_SHOW_BYTES
      }
    )
    return stdout
  } catch {
    return undefined
  }
}

export async function readWorkingTreeFile(
  filePath: string,
  encoding?: GitDiffLegacyEncoding
): Promise<GitBlobReadResult> {
  let fileStat
  try {
    fileStat = await stat(filePath)
  } catch (error) {
    // Why: only ENOENT is a real deletion; other stat errors are read failures, not absence.
    const missing = (error as NodeJS.ErrnoException)?.code === 'ENOENT'
    return { content: '', isBinary: false, exists: !missing, ...(missing ? {} : { failed: true }) }
  }
  if (!fileStat.isFile()) {
    return { content: '', isBinary: false, exists: false }
  }
  if (fileStat.size > MAX_GIT_SHOW_BYTES) {
    // Why: mirror git's maxBuffer cap for working-tree reads so readFile can't pull in huge assets.
    return TOO_LARGE_BLOB
  }
  try {
    const buffer = await readFile(filePath)
    return bufferToBlob(buffer, filePath, encoding)
  } catch {
    // Why: the file exists but could not be read — a read failure, not a deletion.
    return { content: '', isBinary: false, exists: true, failed: true }
  }
}

function bufferToBlob(
  buffer: Buffer,
  filePath?: string,
  encoding?: GitDiffLegacyEncoding
): GitBlobReadResult {
  const isBinary = isBinaryBuffer(buffer)
  // Return base64 for recognized image formats so the renderer can display them
  const isPreviewableBinary = filePath ? isImageOrPdfPreviewPath(filePath) : false
  if (!isBinary && !isPreviewableBinary && encoding && encoding !== 'off' && !isUtf8(buffer)) {
    try {
      return {
        content: new TextDecoder(encoding, { fatal: true }).decode(buffer),
        isBinary: false,
        exists: true,
        legacyEncoding: encoding
      }
    } catch {
      return { content: '', isBinary: true, exists: true }
    }
  }
  return {
    content: isBinary
      ? isPreviewableBinary
        ? buffer.toString('base64')
        : ''
      : buffer.toString('utf-8'),
    isBinary,
    exists: true
  }
}
