import { MEDIA_FILE_MIME_TYPES } from '../../../src/shared/media-file-extensions'
import { filePreviewExtension } from '../../../src/shared/file-preview-kind'

export const PDF_MIME_TYPE = 'application/pdf'

export type MobileFileMedia = {
  worktreeId: string
  relativePath: string
  mimeType: string
  grantId?: string
}

export function mobileFileMedia(worktreeId: string, relativePath?: string): MobileFileMedia | null {
  const mimeType = relativePath ? mobileFileMediaMime(relativePath) : null
  return relativePath && mimeType ? { worktreeId, relativePath, mimeType } : null
}

const MOBILE_OFFICE_MIME_TYPES: Readonly<Record<string, string>> = {
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.ppt': 'application/vnd.ms-powerpoint',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.xls': 'application/vnd.ms-excel',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
}

export function mobileOfficeDocumentMime(path: string): string | null {
  return MOBILE_OFFICE_MIME_TYPES[filePreviewExtension(path)] ?? null
}

// PDFs count as media because they share the download-then-device-viewer path, opened by the shell instead of a <video>.
const MOBILE_FILE_MEDIA_MIME_TYPES: Record<string, string> = {
  ...MEDIA_FILE_MIME_TYPES,
  ...MOBILE_OFFICE_MIME_TYPES,
  '.pdf': PDF_MIME_TYPE
}

export function mobileFileMediaMime(path: string): string | null {
  return MOBILE_FILE_MEDIA_MIME_TYPES[filePreviewExtension(path)] ?? null
}
