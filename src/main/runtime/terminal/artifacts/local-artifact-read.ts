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
  readFileHandleBufferBounded,
  TERMINAL_ARTIFACT_BLOCK_BYTES,
  terminalArtifactContentDigest
} from './artifact-integrity'
import { BINARY_PROBE_BYTES, isBinaryBuffer } from '../../../../shared/binary-buffer'
import type {
  RuntimeFilePreviewResult,
  RuntimeFileReadChunkResult
} from '../../../../shared/runtime-types'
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
  if (grant.contentBlocks) {
    return readVerifiedArtifactBlocks(
      handle,
      grant,
      grant.contentBlocks,
      fileStats.size,
      offset,
      length
    )
  }
  if (grant.contentDigest !== null) {
    // Why: small files use one digest, and some virtual files report zero size despite having content.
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

async function readVerifiedArtifactBlocks(
  handle: FileHandle,
  grant: TerminalFileGrant,
  digests: readonly string[],
  size: number,
  offset: number,
  length: number
): Promise<RuntimeFileReadChunkResult> {
  assertFileReadRange(offset, length)
  if (offset >= size) {
    return fileRangePage(Buffer.alloc(0), offset, size)
  }
  const blockSize = TERMINAL_ARTIFACT_BLOCK_BYTES
  const firstBlock = Math.floor(offset / blockSize)
  const start = firstBlock * blockSize
  const end = Math.min(size, Math.ceil((offset + length) / blockSize) * blockSize)
  const buffer = Buffer.alloc(end - start)
  const { bytesRead } = await handle.read(buffer, 0, buffer.length, start)
  if (bytesRead !== buffer.length) {
    throw new Error('terminal_file_grant_stale')
  }
  // Why: no requested byte leaves the host without matching its grant.
  for (let index = 0; index < buffer.length; index += blockSize) {
    const digest = terminalArtifactContentDigest(buffer.subarray(index, index + blockSize))
    if (digest !== digests[firstBlock + index / blockSize]) {
      throw new Error('terminal_file_grant_stale')
    }
  }
  assertTerminalFileGrantFresh(grant, await handle.stat())
  return fileRangePage(buffer.subarray(offset - start, offset - start + length), offset, size)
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
    // Why: a path swapped for a FIFO would otherwise block a host threadpool thread.
    return await open(grant.absolutePath, flags | OPEN_NOFOLLOW | (constants.O_NONBLOCK ?? 0))
  } catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'ELOOP') {
      throw new Error('terminal_file_grant_stale')
    }
    throw error
  }
}
