import {
  DOC_PREVIEW_FILE_CHANGED_MESSAGE,
  type DocPreviewFileChunk
} from '../../shared/doc-preview-file-access'
import { MAX_FILE_RANGE_READ_BYTES } from '../../shared/file-range-read'
import { MEDIA_FILE_MIME_TYPES } from '../../shared/media-file-extensions'
import { resolveEnvironment } from '../../shared/runtime-environment-store'
import { getRuntimeEnvironmentRegistryRoot } from '../ipc/runtime-environments/runtime-environment-registry-root'
import { callRuntimeEnvironment } from '../ipc/runtime-environments/runtime-environment-transport-routing'
import {
  assertRemoteChunkReadsSupported,
  readRemotePreviewChunk,
  statRemotePreviewFile,
  type GrantedRemoteFilePreviewAddress
} from '../media/remote-file-preview-reader'
import { getDocPreviewGrant, type DocPreviewGrant } from './doc-preview-grant-registry'
import type { RuntimeDocPreviewReadParams } from './doc-preview-file-reader'

const MEDIA_MIMES = new Set(Object.values(MEDIA_FILE_MIME_TYPES))

export type DocPreviewMedia = {
  size: number
  read: (offset: number, length: number) => Promise<Uint8Array>
  close: () => Promise<void>
}

function mediaLifetime(grant: DocPreviewGrant, request: Request) {
  const closed = new AbortController()
  const signal = AbortSignal.any([request.signal, closed.signal])
  return {
    signal,
    close: async () => closed.abort(),
    check: () => {
      signal.throwIfAborted()
      if (getDocPreviewGrant(grant.id) !== grant) {
        throw new Error('Not found')
      }
    }
  }
}

function checkedChunk(value: unknown, length: number): DocPreviewFileChunk & { bytes: Buffer } {
  if (typeof value !== 'object' || value === null) {
    throw new Error('The paired machine returned an unreadable file chunk.')
  }
  const {
    size,
    contentBase64,
    bytesRead,
    mtimeMs,
    ctimeMs,
    eof,
    mimeType
  }: Partial<Record<keyof DocPreviewFileChunk, unknown>> = value
  if (
    typeof size !== 'number' ||
    !Number.isSafeInteger(size) ||
    size < 0 ||
    typeof contentBase64 !== 'string' ||
    contentBase64.length > Math.ceil(length / 3) * 4 ||
    typeof bytesRead !== 'number' ||
    typeof mtimeMs !== 'number' ||
    !Number.isFinite(mtimeMs) ||
    typeof ctimeMs !== 'number' ||
    !Number.isFinite(ctimeMs) ||
    typeof eof !== 'boolean' ||
    (mimeType !== undefined && typeof mimeType !== 'string')
  ) {
    throw new Error('The paired machine returned an unreadable file chunk.')
  }
  const bytes = Buffer.from(contentBase64, 'base64')
  if (bytes.length !== bytesRead || bytesRead > length) {
    throw new Error('The paired machine returned an unreadable file chunk.')
  }
  return { size, contentBase64, bytesRead, mtimeMs, ctimeMs, eof, mimeType, bytes }
}

export async function openWorkspaceDocPreviewMedia(
  grant: DocPreviewGrant,
  environmentId: string,
  params: RuntimeDocPreviewReadParams,
  request: Request
): Promise<{ media: DocPreviewMedia; contentType: string } | null> {
  const registry = getRuntimeEnvironmentRegistryRoot()
  const environment = resolveEnvironment(registry, environmentId)
  const revision = environment.pairingRevision ?? environment.createdAt
  const life = mediaLifetime(grant, request)
  const read = async (offset: number, length: number) => {
    life.check()
    const response = await callRuntimeEnvironment(
      registry,
      environmentId,
      'files.readDocPreviewChunk',
      { ...params, offset, length, media: true },
      15_000,
      revision,
      undefined,
      { signal: life.signal }
    )
    if (!response.ok) {
      if (
        response.error.code === 'method_not_found' ||
        response.error.message === 'doc_preview_media_unsupported'
      ) {
        return null
      }
      throw new Error(response.error.message)
    }
    life.check()
    return checkedChunk(response.result, length)
  }
  // The first range already supplies the size needed for suffix ranges and HEAD.
  const match = /^bytes=(\d+)-(\d*)$/.exec(request.headers.get('range') ?? 'bytes=0-')
  const start = Number(match?.[1])
  const end = match?.[2] ? Number(match[2]) : Number.MAX_SAFE_INTEGER
  const useRequested =
    request.method !== 'HEAD' &&
    Number.isSafeInteger(start) &&
    Number.isSafeInteger(end) &&
    end >= start
  const offset = useRequested ? start : 0
  const length = useRequested ? Math.min(MAX_FILE_RANGE_READ_BYTES, end - start + 1) : 1
  const first = await read(offset, length)
  if (!first?.mimeType || !MEDIA_MIMES.has(first.mimeType)) {
    return null
  }
  let prefetched: Buffer | null = first.bytes
  const { size, mtimeMs, ctimeMs, mimeType } = first
  return {
    contentType: mimeType,
    media: {
      size,
      read: async (position, count) => {
        life.check()
        const page = prefetched
        prefetched = null
        if (page && position === offset && page.length > 0) {
          return page.subarray(0, count)
        }
        const chunk = await read(position, count)
        if (
          !chunk ||
          chunk.size !== size ||
          chunk.mtimeMs !== mtimeMs ||
          chunk.ctimeMs !== ctimeMs ||
          chunk.mimeType !== mimeType
        ) {
          throw new Error(DOC_PREVIEW_FILE_CHANGED_MESSAGE)
        }
        return chunk.bytes
      },
      close: life.close
    }
  }
}

export async function openGrantedDocPreviewMedia(
  grant: DocPreviewGrant,
  address: GrantedRemoteFilePreviewAddress,
  request: Request
): Promise<DocPreviewMedia> {
  const life = mediaLifetime(grant, request)
  life.check()
  const { size } = await statRemotePreviewFile(address, life.signal)
  if (size > 0) {
    await assertRemoteChunkReadsSupported(address, life.signal)
  }
  return {
    size,
    read: async (offset, length) => {
      life.check()
      const bytes = await readRemotePreviewChunk(address, offset, length, life.signal)
      life.check()
      return bytes
    },
    close: life.close
  }
}
