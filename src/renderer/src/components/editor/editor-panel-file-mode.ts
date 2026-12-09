import { detectLanguage } from '../../../../shared/editor-language/editor-language-detect'
import { IMAGE_FILE_MIME_TYPES } from '../../../../shared/image-file-extensions'
import { MEDIA_FILE_MIME_TYPES } from '../../../../shared/media-file-extensions'
import type { OpenFile } from '@/store/slices/editor'
import { getEditorToggleModes } from './markdown-preview-controls'

const BINARY_PREVIEW_EXTENSIONS = new Set([
  ...Object.keys(IMAGE_FILE_MIME_TYPES).filter((extension) => extension !== '.svg'),
  ...Object.keys(MEDIA_FILE_MIME_TYPES),
  '.pdf'
])

function hasBinaryPreview(filePath: string): boolean {
  const dot = filePath.lastIndexOf('.')
  return dot !== -1 && BINARY_PREVIEW_EXTENSIONS.has(filePath.slice(dot).toLowerCase())
}

export function isAbsolutePathLike(value: string): boolean {
  return value.startsWith('/') || value.startsWith('\\\\') || /^[A-Za-z]:[\\/]/.test(value)
}

export function canUseChangesModeForFile(file: OpenFile): boolean {
  return (
    file.mode === 'edit' &&
    !file.isUntitled &&
    file.relativePath !== file.filePath &&
    !isAbsolutePathLike(file.relativePath)
  )
}

// Store-only Changes gate shared by the toolbar and shortcut; loaded-binary checks stay with panel content.
export function canToggleChangesModeForFile(file: OpenFile): boolean {
  if (!canUseChangesModeForFile(file) || file.csvPreviewOnly) {
    return false
  }
  // Why: PDFs, media and raster images load as binary, where the toolbar hides Changes; SVG loads as markup.
  if (filePreviewForPath(file.filePath) !== null && !isSvgFilePath(file.filePath)) {
    return false
  }
  // Why: matches the render model's viewerLanguage — read-only tabs render as plaintext.
  const language = file.readOnly ? 'plaintext' : detectLanguage(file.filePath)
  return getEditorToggleModes({ language, mode: file.mode, diffSource: file.diffSource }).includes(
    'changes'
  )
}

// Store-only Changes gate shared by the toolbar and shortcut; loaded-binary checks stay with panel content.
export function canToggleChangesModeForFile(file: OpenFile): boolean {
  if (!canUseChangesModeForFile(file) || file.csvPreviewOnly) {
    return false
  }
  // Why: PDFs, media and raster images load as binary, where the toolbar hides Changes; SVG loads as markup.
  if (hasBinaryPreview(file.filePath)) {
    return false
  }
  // Why: matches the render model's viewerLanguage; read-only tabs render as plaintext.
  const language = file.readOnly ? 'plaintext' : detectLanguage(file.filePath)
  return getEditorToggleModes({ language, mode: file.mode, diffSource: file.diffSource }).includes(
    'changes'
  )
}
