import { IMAGE_FILE_MIME_TYPES } from '../image-file-extensions'

export const ISSUES_ATTACHMENTS_RUNTIME_CAPABILITY = 'issues.attachments.v1' as const
export const ISSUE_ATTACHMENT_MAX_BYTES = 24 * 1024 * 1024
export const ISSUE_ATTACHMENT_MAX_PER_ISSUE = 12
export const ISSUE_ATTACHMENT_CHUNK_BYTES = 192 * 1024
export const ISSUE_ATTACHMENT_CHUNK_BASE64_CHARS = (ISSUE_ATTACHMENT_CHUNK_BYTES / 3) * 4

export type IssueAttachment = { id: string; name: string; byteLength: number }
export type IssueAttachmentChunk = { contentBase64: string; nextOffset: number | null }

export function issueAttachmentRasterMime(name: string): string | undefined {
  const suffix = name.slice(name.lastIndexOf('.')).toLowerCase()
  // Active formats are only available as downloads, never inline previews.
  return suffix === '.svg' ? undefined : IMAGE_FILE_MIME_TYPES[suffix]
}

export async function readIssueAttachmentBytes(
  byteLength: number,
  read: (offset: number) => Promise<IssueAttachmentChunk>
): Promise<ArrayBuffer> {
  if (
    !Number.isSafeInteger(byteLength) ||
    byteLength < 0 ||
    byteLength > ISSUE_ATTACHMENT_MAX_BYTES
  ) {
    throw new Error('Invalid issue attachment size.')
  }
  const buffer = new ArrayBuffer(byteLength)
  const bytes = new Uint8Array(buffer)
  let offset = 0
  do {
    const chunk = await read(offset)
    if (chunk.contentBase64.length > ISSUE_ATTACHMENT_CHUNK_BASE64_CHARS) {
      throw new Error('Invalid issue attachment chunk.')
    }
    const binary = atob(chunk.contentBase64)
    const end = offset + binary.length
    if (
      end > byteLength ||
      (chunk.nextOffset === null
        ? end !== byteLength
        : end <= offset || end >= byteLength || chunk.nextOffset !== end)
    ) {
      throw new Error('Invalid issue attachment chunk.')
    }
    for (let index = 0; index < binary.length; index++) {
      bytes[offset + index] = binary.charCodeAt(index)
    }
    offset = end
  } while (offset < byteLength)
  return buffer
}
