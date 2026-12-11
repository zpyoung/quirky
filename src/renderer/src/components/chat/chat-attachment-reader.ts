import { chatImageAccess } from '@/lib/local-file-access'
import { blobToBase64 } from '@/lib/image-blob-png'
import { callRuntimeRpc, runtimeEnvironmentSupportsCapability } from '@/runtime/runtime-rpc-client'
import { getRuntimeEnvironmentRevision } from '@/runtime/runtime-environment-revision'
import { readRuntimeFilePreview } from '@/runtime/runtime-file-read-client'
import {
  AGENT_SESSION_ATTACHMENT_RANGES_CAPABILITY,
  AGENT_SESSION_ATTACHMENT_SESSION_SCOPE_CAPABILITY
} from '../../../../shared/agent-session-runtime-capabilities'
import type { DocPreviewFileChunk } from '../../../../shared/doc-preview-file-access'
import type { RuntimeClientTarget } from '../../../../shared/runtime-client-target'
import type { RuntimeFilePreviewResult } from '../../../../shared/runtime-file-contracts'
import {
  chatStoredFileName,
  isChatAttachmentPlainText
} from '../../../../shared/native-chat-file-attachments'

export type ChatAttachment = {
  name: string
  path: string
  image: boolean
  target: RuntimeClientTarget
  sessionId?: string
  pairingRevision?: number
  worktreeId?: string | null
  workspaceRoot?: string | null
}

async function attachmentReadAddress(
  file: ChatAttachment
): Promise<{ path: string; sessionId?: string }> {
  const { path, sessionId, target } = file
  return sessionId &&
    target.kind === 'environment' &&
    (await runtimeEnvironmentSupportsCapability(
      target.environmentId,
      AGENT_SESSION_ATTACHMENT_SESSION_SCOPE_CAPABILITY,
      15_000
    ))
    ? { path, sessionId }
    : { path }
}

const INLINE_LIMIT = 8 * 1024 * 1024
const TEXT_LIMIT = 256 * 1024

export type ChatAttachmentPreview =
  | { kind: 'image'; src: string; dispose?: () => void }
  | { kind: 'pdf'; content: string }
  | { kind: 'text'; text: string; truncated?: boolean }
  | { kind: 'download'; notice: string; updateRequired?: true }

async function supportsRanges(file: ChatAttachment): Promise<boolean> {
  return (
    file.target.kind === 'local' ||
    (await runtimeEnvironmentSupportsCapability(
      file.target.environmentId,
      AGENT_SESSION_ATTACHMENT_RANGES_CAPABILITY,
      15_000
    ))
  )
}

export async function* readChatAttachmentChunks(
  file: ChatAttachment,
  signal?: AbortSignal
): AsyncGenerator<DocPreviewFileChunk> {
  const address = await attachmentReadAddress(file)
  let offset = 0
  let version: { size: number; mtimeMs: number; ctimeMs: number } | undefined
  for (;;) {
    signal?.throwIfAborted()
    const chunk = await callRuntimeRpc<DocPreviewFileChunk>(
      file.target,
      'agentSessionAttachment.read',
      { ...address, offset },
      {
        expectedEnvironmentPairingRevision: file.pairingRevision,
        signal,
        timeoutMs: 15_000
      }
    )
    if (
      version &&
      (chunk.size !== version.size ||
        chunk.mtimeMs !== version.mtimeMs ||
        chunk.ctimeMs !== version.ctimeMs)
    ) {
      throw new Error('The attachment changed while it was being read.')
    }
    version ??= { size: chunk.size, mtimeMs: chunk.mtimeMs, ctimeMs: chunk.ctimeMs }
    if (!chunk.eof && chunk.bytesRead <= 0) {
      throw new Error('The attachment could not be read.')
    }
    yield chunk
    if (chunk.eof) {
      return
    }
    offset += chunk.bytesRead
  }
}

function previewFromBytes(parts: BlobPart[], mime: string): { src: string; dispose: () => void } {
  const src = URL.createObjectURL(new Blob(parts, { type: mime }))
  return { src, dispose: () => URL.revokeObjectURL(src) }
}

async function readWholePreview(
  file: ChatAttachment,
  signal?: AbortSignal
): Promise<RuntimeFilePreviewResult> {
  if (
    file.target.kind === 'environment' &&
    attachmentPairingRevision(file.target) !== file.pairingRevision
  ) {
    throw new Error('The paired host changed while the attachment was open.')
  }
  if (chatStoredFileName(file.path)) {
    return callRuntimeRpc(
      file.target,
      'agentSessionAttachment.read',
      await attachmentReadAddress(file),
      {
        expectedEnvironmentPairingRevision: file.pairingRevision,
        signal,
        timeoutMs: 15_000
      }
    )
  }
  return readRuntimeFilePreview(
    { target: file.target, worktreeId: file.worktreeId, worktreePath: file.workspaceRoot },
    file.path,
    file.image ? chatImageAccess() : undefined
  )
}

function decodeBase64(content: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(content), (character) => character.charCodeAt(0))
}

export async function readChatAttachment(
  file: ChatAttachment,
  signal?: AbortSignal
): Promise<ChatAttachmentPreview> {
  if (!chatStoredFileName(file.path) || !(await supportsRanges(file))) {
    if (chatStoredFileName(file.path) && !file.image) {
      return {
        kind: 'download',
        notice: 'Update the host to preview this attachment.',
        updateRequired: true
      }
    }
    const whole = await readWholePreview(file, signal)
    signal?.throwIfAborted()
    if (whole.mimeType?.startsWith('image/')) {
      return { kind: 'image', ...previewFromBytes([decodeBase64(whole.content)], whole.mimeType) }
    }
    if (whole.mimeType === 'application/pdf') {
      return { kind: 'pdf', content: whole.content }
    }
    if (!whole.isBinary) {
      return {
        kind: 'text',
        text: whole.content.slice(0, TEXT_LIMIT),
        truncated: whole.content.length > TEXT_LIMIT
      }
    }
    return { kind: 'download', notice: 'No inline preview for this file type.' }
  }
  const parts: BlobPart[] = []
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let mime = ''
  let text = ''
  for await (const chunk of readChatAttachmentChunks(file, signal)) {
    mime = chunk.mimeType ?? ''
    if (mime.startsWith('image/') || mime === 'application/pdf') {
      if (chunk.size > INLINE_LIMIT) {
        return {
          kind: 'download',
          notice: 'This file is too large to preview. Save a copy to open it.'
        }
      }
      parts.push(decodeBase64(chunk.contentBase64))
      continue
    }
    const bytes = decodeBase64(chunk.contentBase64)
    try {
      text = decoder.decode(bytes.subarray(0, TEXT_LIMIT), { stream: bytes.length > TEXT_LIMIT })
    } catch {
      return { kind: 'download', notice: 'No inline preview for this file type.' }
    }
    if (!isChatAttachmentPlainText(text)) {
      return { kind: 'download', notice: 'No inline preview for this file type.' }
    }
    return { kind: 'text', text, truncated: bytes.length < chunk.size || bytes.length > TEXT_LIMIT }
  }
  return mime.startsWith('image/')
    ? { kind: 'image', ...previewFromBytes(parts, mime) }
    : { kind: 'pdf', content: await blobToBase64(new Blob(parts, { type: mime })) }
}

export async function saveChatAttachmentCopy(
  file: ChatAttachment,
  signal: AbortSignal
): Promise<void> {
  if (!chatStoredFileName(file.path) || !(await supportsRanges(file))) {
    const response = await readWholePreview(file, signal)
    signal.throwIfAborted()
    if (response.isBinary && !response.content) {
      throw new Error('This host did not return the file bytes.')
    }
    await window.api.fs.saveDownloadedFile({
      suggestedName: file.name,
      content: response.content,
      encoding: response.isBinary ? 'base64' : 'utf8'
    })
    return
  }
  const transfer = await window.api.fs.startDownloadedFile({ suggestedName: file.name })
  if (transfer.canceled) {
    return
  }
  let finished = false
  try {
    for await (const chunk of readChatAttachmentChunks(file, signal)) {
      if (chunk.bytesRead > 0) {
        await window.api.fs.appendDownloadedFileChunk({
          transferId: transfer.transferId,
          contentBase64: chunk.contentBase64
        })
      }
    }
    signal.throwIfAborted()
    await window.api.fs.finishDownloadedFile({ transferId: transfer.transferId })
    finished = true
  } finally {
    if (!finished) {
      await window.api.fs.cancelDownloadedFile({ transferId: transfer.transferId }).catch(() => {})
    }
  }
}

export function attachmentPairingRevision(target: RuntimeClientTarget): number | undefined {
  return target.kind === 'environment'
    ? getRuntimeEnvironmentRevision(target.environmentId)
    : undefined
}
