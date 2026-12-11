import { extname } from 'node:path'
import type { RuntimeFilePreviewResult } from '../../shared/runtime-file-contracts'
import type { DocPreviewFileFailureReason } from '../../shared/doc-preview-scheme'
import { FONT_FILE_MIME_TYPES } from '../../shared/font-file-extensions'
import { MEDIA_FILE_MIME_TYPES } from '../../shared/media-file-extensions'
import { callRuntimeEnvironment } from '../ipc/runtime-environments/runtime-environment-transport-routing'
import { SSH_HOST_NOT_SERVED_MESSAGE } from '../providers/ssh-host-not-served-error'
import {
  resolveDocPreviewAuthorityPaths,
  resolveDocPreviewCandidatePath,
  resolveDocPreviewTargetPath,
  toRuntimeWorktreeRelativeDirectoryPath,
  toRuntimeWorktreeRelativePath,
  getDocPreviewGrant,
  type DocPreviewGrant
} from './doc-preview-grant-registry'
import { isBinaryBuffer } from '../../shared/binary-buffer'
import {
  DOC_PREVIEW_FILE_CHANGED_MESSAGE,
  type DocPreviewFileChunk
} from '../../shared/doc-preview-file-access'
import { getRuntimeEnvironmentRegistryRoot } from '../ipc/runtime-environments/runtime-environment-registry-root'
import { readDocPreviewTerminalFile } from './doc-preview-terminal-file-reader'
import {
  openGrantedDocPreviewMedia,
  openWorkspaceDocPreviewMedia,
  type DocPreviewMedia
} from './doc-preview-ranged-media'

// Why: under files.readDocPreviewChunk's 512 KiB cap, and a multiple of 3 so its base64 has no padding.
const DOC_PREVIEW_CHUNK_BYTES = 384 * 1024

const DOC_PREVIEW_READ_TIMEOUT_MS = 15_000

/** Older hosts may refuse a binary format, so report the file type they cannot send. */
const UNSERVABLE_ASSET_PREVIEW_MESSAGE = 'This workspace cannot send this file type to a preview.'

/** `files.read` clamps text at the host's cap and reports it; serving the clamped bytes would
 *  render a silently half-finished document. */
const TRUNCATED_PREVIEW_MESSAGE = 'This document is too large for the server to send in full.'

/** The paired host rejects an over-cap asset outright instead of clamping it. */
const RUNTIME_TOO_LARGE_ERROR = 'file_too_large'

/** Previews fail closed on a host without scoped reads. */
const RUNTIME_DOC_PREVIEW_UPDATE_REQUIRED_MESSAGE =
  'Secure document previews require a newer Quirky on the paired machine. Update it and try again.'

const TOO_LARGE_OUTCOME: DocPreviewReadOutcome = {
  ok: false,
  status: 413,
  reason: 'too-large',
  message: TRUNCATED_PREVIEW_MESSAGE
}

const UNSUPPORTED_ASSET_OUTCOME: DocPreviewReadOutcome = {
  ok: false,
  status: 415,
  reason: 'unsupported-asset',
  message: UNSERVABLE_ASSET_PREVIEW_MESSAGE
}

function isTooLargeReadError(error: unknown): boolean {
  return error instanceof Error && error.message === RUNTIME_TOO_LARGE_ERROR
}

export type DocPreviewReadOutcome =
  | { ok: true; bytes: Buffer; contentType: string }
  | { ok: true; media: DocPreviewMedia; contentType: string }
  | { ok: false; status: number; reason: DocPreviewFileFailureReason; message: string }

const DOC_PREVIEW_CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/plain; charset=utf-8',
  '.csv': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
  '.pdf': 'application/pdf',
  ...FONT_FILE_MIME_TYPES
}

export function docPreviewContentType(relativePath: string): string {
  return (
    DOC_PREVIEW_CONTENT_TYPES[extname(relativePath).toLowerCase()] ?? 'application/octet-stream'
  )
}

type PreviewFileBytes = {
  content: string
  isBinary: boolean
  truncated?: boolean
  /** Set by every owner that agreed to serve the bytes, so it also survives a 0-byte file. */
  mimeType?: string
}

function toOutcome(source: PreviewFileBytes, contentType: string): DocPreviewReadOutcome {
  if (source.truncated) {
    return TOO_LARGE_OUTCOME
  }
  if (!source.isBinary) {
    return { ok: true, bytes: Buffer.from(source.content, 'utf8'), contentType }
  }
  if (source.content) {
    return { ok: true, bytes: Buffer.from(source.content, 'base64'), contentType }
  }
  // Why: an empty binary body is two different answers. A host that still named the file's type
  // read a 0-byte file, and 0 bytes is what it should serve; a host that named no type declined
  // the format outright and has nothing to send.
  return source.mimeType
    ? { ok: true, bytes: Buffer.alloc(0), contentType }
    : UNSUPPORTED_ASSET_OUTCOME
}

export type RuntimeDocPreviewReadParams = {
  worktree: string
  relativePath: string
  entryRelativePath: string
  implicitRootRelativePath: string | null
  authorizedRootRelativePaths: string[]
}

async function readRuntimeDocPreviewFile(
  environmentId: string,
  params: RuntimeDocPreviewReadParams
): Promise<PreviewFileBytes> {
  const userDataPath = getRuntimeEnvironmentRegistryRoot()
  const response = await callRuntimeEnvironment(
    userDataPath,
    environmentId,
    'files.readDocPreview',
    params,
    DOC_PREVIEW_READ_TIMEOUT_MS
  )
  if (!response.ok) {
    // Why the rewrite: fail-closed on an old host is deliberate, so tell the reader what to do —
    // the raw method_not_found wording reads as a broken preview, not an out-of-date machine.
    throw new Error(
      response.error.code === 'method_not_found'
        ? RUNTIME_DOC_PREVIEW_UPDATE_REQUIRED_MESSAGE
        : response.error.message
    )
  }
  const preview = response.result as RuntimeFilePreviewResult
  return {
    content: preview.content,
    isBinary: preview.isBinary,
    ...(preview.mimeType ? { mimeType: preview.mimeType } : {})
  }
}

function notFoundOutcome(message = 'Not found'): DocPreviewReadOutcome {
  return { ok: false, status: 404, reason: 'unreadable', message }
}

function isDocPreviewFileChunk(value: unknown): value is DocPreviewFileChunk {
  if (typeof value !== 'object' || value === null) {
    return false
  }
  const chunk: Partial<Record<keyof DocPreviewFileChunk, unknown>> = value
  return (
    typeof chunk.contentBase64 === 'string' &&
    typeof chunk.size === 'number' &&
    typeof chunk.mtimeMs === 'number' &&
    typeof chunk.ctimeMs === 'number' &&
    (chunk.mimeType === undefined || typeof chunk.mimeType === 'string')
  )
}

/** A file too large for one reply, read by range under the same grant checks as a whole read. */
async function readRuntimeDocPreviewFileInChunks(
  grant: DocPreviewGrant,
  environmentId: string,
  params: RuntimeDocPreviewReadParams
): Promise<{ bytes: Buffer; mimeType?: string }> {
  const chunks: Buffer[] = []
  let first: DocPreviewFileChunk | null = null
  let offset = 0
  do {
    // Why: a closed preview revokes its grant; stop paging a file nobody will see.
    if (!getDocPreviewGrant(grant.id)) {
      throw new Error('Not found')
    }
    const response = await callRuntimeEnvironment(
      getRuntimeEnvironmentRegistryRoot(),
      environmentId,
      'files.readDocPreviewChunk',
      { ...params, offset, length: DOC_PREVIEW_CHUNK_BYTES },
      DOC_PREVIEW_READ_TIMEOUT_MS
    )
    if (!response.ok) {
      // Hosts before ranged preview reads keep the one-reply size refusal.
      throw new Error(
        response.error.code === 'method_not_found'
          ? RUNTIME_TOO_LARGE_ERROR
          : response.error.message
      )
    }
    if (!isDocPreviewFileChunk(response.result)) {
      throw new Error('The paired machine returned an unreadable file chunk.')
    }
    const chunk = response.result
    first ??= chunk
    const bytes = Buffer.from(chunk.contentBase64, 'base64')
    // Why: every chunk reports the opened file's version, so a rewrite between chunks is never spliced.
    if (
      bytes.length === 0 ||
      offset + bytes.length > first.size ||
      chunk.size !== first.size ||
      chunk.mtimeMs !== first.mtimeMs ||
      chunk.ctimeMs !== first.ctimeMs
    ) {
      throw new Error(DOC_PREVIEW_FILE_CHANGED_MESSAGE)
    }
    chunks.push(bytes)
    offset += bytes.length
  } while (offset < first.size)
  return { bytes: Buffer.concat(chunks), mimeType: first.mimeType }
}

function runtimeWorkspaceReadParams(
  grant: DocPreviewGrant,
  absolutePath: string
): RuntimeDocPreviewReadParams | null {
  if (grant.owner.kind !== 'runtime') {
    return null
  }
  const { worktreeRoot, worktreeSelector } = grant.owner
  const worktreeRelativePath = toRuntimeWorktreeRelativePath(worktreeRoot, absolutePath)
  const authority = resolveDocPreviewAuthorityPaths(grant)
  const entryRelativePath = authority.entryPath
    ? toRuntimeWorktreeRelativePath(worktreeRoot, authority.entryPath)
    : null
  if (!worktreeRelativePath || !entryRelativePath) {
    return null
  }
  return {
    worktree: worktreeSelector,
    relativePath: worktreeRelativePath,
    entryRelativePath,
    implicitRootRelativePath: authority.implicitRootPath
      ? toRuntimeWorktreeRelativeDirectoryPath(worktreeRoot, authority.implicitRootPath)
      : null,
    authorizedRootRelativePaths: authority.authorizedRootPaths
      .map((root) => toRuntimeWorktreeRelativeDirectoryPath(worktreeRoot, root))
      .filter((root): root is string => root !== null)
  }
}

/** Reads one in-grant path over the same channel the editor uses for that owner. */
export async function readDocPreviewFile(
  grant: DocPreviewGrant,
  relativePath: string,
  request?: Request
): Promise<DocPreviewReadOutcome> {
  const candidatePath = resolveDocPreviewCandidatePath(grant, relativePath)
  if (!candidatePath) {
    return notFoundOutcome()
  }
  const absolutePath = resolveDocPreviewTargetPath(grant, relativePath)
  if (!absolutePath) {
    return {
      ok: false,
      status: 403,
      reason: 'authorization-required',
      message: 'This file needs permission before the preview can read it.'
    }
  }
  const contentType = docPreviewContentType(relativePath)
  try {
    if (grant.owner.kind === 'ssh') {
      return notFoundOutcome(SSH_HOST_NOT_SERVED_MESSAGE)
    }
    const runtimeOwner = grant.owner
    const mediaRequest = MEDIA_FILE_MIME_TYPES[extname(relativePath).toLowerCase()]
      ? request
      : undefined
    const terminalRead =
      runtimeOwner.fileAccess === 'terminal-artifact'
        ? await readDocPreviewTerminalFile(grant, absolutePath, mediaRequest)
        : null
    if (terminalRead && 'preview' in terminalRead) {
      return toOutcome(terminalRead.preview, contentType)
    }
    if (mediaRequest && terminalRead && 'mediaAddress' in terminalRead) {
      return {
        ok: true,
        contentType: terminalRead.mimeType,
        media: await openGrantedDocPreviewMedia(grant, terminalRead.mediaAddress, mediaRequest)
      }
    }
    const params =
      terminalRead && 'workspaceParams' in terminalRead
        ? terminalRead.workspaceParams
        : runtimeWorkspaceReadParams(grant, absolutePath)
    if (!params) {
      // Why: files.read is worktree-scoped, so a doc outside the worktree has no client-side channel.
      return notFoundOutcome()
    }
    if (mediaRequest) {
      const ranged = await openWorkspaceDocPreviewMedia(
        grant,
        runtimeOwner.environmentId,
        params,
        mediaRequest
      )
      return ranged ? { ok: true, ...ranged } : UNSUPPORTED_ASSET_OUTCOME
    }
    try {
      return toOutcome(
        await readRuntimeDocPreviewFile(runtimeOwner.environmentId, params),
        contentType
      )
    } catch (error) {
      if (!isTooLargeReadError(error)) {
        throw error
      }
      const paged = await readRuntimeDocPreviewFileInChunks(
        grant,
        runtimeOwner.environmentId,
        params
      )
      // The sniff the host applies to a whole text read.
      return !paged.mimeType && isBinaryBuffer(paged.bytes)
        ? UNSUPPORTED_ASSET_OUTCOME
        : { ok: true, bytes: paged.bytes, contentType }
    }
  } catch (error) {
    return isTooLargeReadError(error)
      ? TOO_LARGE_OUTCOME
      : notFoundOutcome(error instanceof Error ? error.message : undefined)
  }
}
