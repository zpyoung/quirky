import { open, constants, type FileHandle } from 'node:fs/promises'
import { extname } from 'node:path'
import type { TerminalFileGrant } from './file-grants'
import {
  LOCAL_PREVIEWABLE_BINARY_MAX_BYTES,
  MOBILE_FILE_READ_MAX_BYTES,
  RUNTIME_PREVIEWABLE_BINARY_MIME_TYPES,
  previewableBinaryByteLimit
} from '../../files/file-preview-budget'
import {
  assertTerminalArtifactContentUnchanged,
  assertTerminalFileGrantFresh,
  canonicalPathForArtifactComparison,
  localTerminalArtifactRoots,
  readFileHandleBufferBounded
} from './artifact-integrity'
import { BINARY_PROBE_BYTES, isBinaryBuffer } from '../../../../shared/binary-buffer'
import type {
  RuntimeFilePreviewResult,
  RuntimeFileReadChunkResult
} from '../../../../shared/runtime-types'
import { isPathInsideOrEqual } from '../../../../shared/cross-platform-path'
import { FONT_FILE_MIME_TYPES } from '../../../../shared/font-file-extensions'
import {
  assertFileReadRange,
  fileRangePage,
  readFileHandleRange
} from '../../../ipc/filesystem/local-file-range-read'

const OPEN_NOFOLLOW = typeof constants.O_NOFOLLOW === 'number' ? constants.O_NOFOLLOW : 0

export async function readLocalTerminalArtifactFileFromHandle(
  handle: FileHandle,
  grant: TerminalFileGrant
): Promise<string> {
  const fileStat = await handle.stat()
  if (fileStat.isDirectory()) {
    throw new Error('Cannot read a directory')
  }
  assertTerminalFileGrantFresh(grant, fileStat)
  if (fileStat.size > MOBILE_FILE_READ_MAX_BYTES) {
    // Why: as files.read does, name a binary before its size refuses it, so no reader pages it as text.
    const probe = await readFileHandleBufferBounded(handle, BINARY_PROBE_BYTES)
    throw new Error(isBinaryBuffer(probe) ? 'binary_file' : 'file_too_large')
  }
  const buffer = await readFileHandleBufferBounded(handle, MOBILE_FILE_READ_MAX_BYTES + 1)
  assertTerminalArtifactContentUnchanged(grant, buffer)
  if (isBinaryBuffer(buffer)) {
    throw new Error('binary_file')
  }
  return buffer.toString('utf8')
}

export async function readLocalTerminalArtifactPreviewFromHandle(
  handle: FileHandle,
  grant: TerminalFileGrant,
  maxContentBytes: number | undefined
): Promise<RuntimeFilePreviewResult> {
  const fileStats = await handle.stat()
  if (fileStats.isDirectory()) {
    throw new Error('Cannot preview a directory')
  }
  assertTerminalFileGrantFresh(grant, fileStats)
  const extension = extname(grant.absolutePath).toLowerCase()
  const fontMimeType = FONT_FILE_MIME_TYPES[extension]
  const mimeType = fontMimeType ?? RUNTIME_PREVIEWABLE_BINARY_MIME_TYPES[extension]
  if (mimeType) {
    const binaryMaxBytes =
      maxContentBytes === undefined
        ? LOCAL_PREVIEWABLE_BINARY_MAX_BYTES
        : previewableBinaryByteLimit(maxContentBytes)
    if (fileStats.size > binaryMaxBytes) {
      throw new Error('file_too_large')
    }
    const buffer = await readFileHandleBufferBounded(handle, binaryMaxBytes + 1)
    if (buffer.byteLength > binaryMaxBytes) {
      throw new Error('file_too_large')
    }
    assertTerminalArtifactContentUnchanged(grant, buffer)
    return {
      content: buffer.toString('base64'),
      isBinary: true,
      isImage: !fontMimeType,
      mimeType
    }
  }

  const content = await readLocalTerminalArtifactFileFromHandle(handle, grant)
  return { content, isBinary: false }
}

/** A page of a granted file; any type, since a download only moves its bytes. */
export async function readLocalTerminalArtifactRangeFromHandle(
  handle: FileHandle,
  grant: TerminalFileGrant,
  offset: number,
  length: number
): Promise<RuntimeFileReadChunkResult> {
  const fileStats = await handle.stat()
  if (!fileStats.isFile()) {
    throw new Error('Cannot read a directory')
  }
  assertTerminalFileGrantFresh(grant, fileStats)
  if (grant.contentDigest !== null) {
    // Why: a file small enough to be digested is verified whole, so no page carries unpinned bytes.
    assertFileReadRange(offset, length)
    const buffer = await readFileHandleBufferBounded(handle, LOCAL_PREVIEWABLE_BINARY_MAX_BYTES + 1)
    assertTerminalArtifactContentUnchanged(grant, buffer)
    return fileRangePage(buffer.subarray(offset, offset + length), offset, buffer.byteLength)
  }
  const page = await readFileHandleRange(handle, fileStats.size, offset, length)
  // Why: a file rewritten during this read must not land a torn page.
  assertTerminalFileGrantFresh(grant, await handle.stat())
  return page
}

export async function assertLocalTerminalArtifactPathStillCanonical(
  filePath: string
): Promise<void> {
  const currentPath = await canonicalPathForArtifactComparison(filePath)
  if (currentPath !== filePath) {
    throw new Error('terminal_file_grant_stale')
  }
}

export async function openLocalTerminalArtifactGrant(
  grant: TerminalFileGrant,
  flags: number
): Promise<FileHandle> {
  await assertLocalTerminalArtifactPathStillCanonical(grant.absolutePath)
  try {
    return await open(grant.absolutePath, flags | OPEN_NOFOLLOW)
  } catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'ELOOP') {
      throw new Error('terminal_file_grant_stale')
    }
    throw error
  }
}

export async function resolveAllowedLocalTerminalArtifactPath(
  absolutePath: string,
  worktreePath: string
): Promise<string | null> {
  const roots = await localTerminalArtifactRoots(worktreePath)
  const canonicalPath = await canonicalPathForArtifactComparison(absolutePath)
  return roots.some((root) => isPathInsideOrEqual(root, canonicalPath)) ? canonicalPath : null
}
