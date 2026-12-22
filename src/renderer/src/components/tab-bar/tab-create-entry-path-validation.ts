import { normalizeAbsolutePath } from '@/lib/terminal-path-normalization'
import { isAbsolutePathLike } from '../editor/editor-panel-file-mode'

export function isTabEntryAbsolutePathLike(query: string): boolean {
  return isAbsolutePathLike(query.trim())
}

function assertTabEntryPathHasNoControlCharacters(trimmed: string): void {
  if (Array.from(trimmed).some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)) {
    throw new Error('File paths cannot contain control characters.')
  }
}

export function validateNewTabEntryAbsolutePath(query: string): string {
  const trimmed = query.trim()
  if (!trimmed) {
    throw new Error('Enter a URL or file path.')
  }
  assertTabEntryPathHasNoControlCharacters(trimmed)
  if (trimmed === '~' || trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    throw new Error('Home-relative paths are not supported here.')
  }
  if (/[\\/]$/.test(trimmed)) {
    throw new Error('Enter a file path, not a directory path.')
  }
  if (!isAbsolutePathLike(trimmed)) {
    throw new Error('Enter an absolute file path.')
  }
  const normalized = normalizeAbsolutePath(trimmed)
  if (!normalized) {
    throw new Error('Enter an absolute file path.')
  }
  if (normalized.rootKind !== 'posix') {
    throw new Error('Enter an absolute path for this computer.')
  }
  return normalized.normalized
}

export function validateNewTabEntryRelativePath(query: string): string {
  // Keep tab-created paths workspace-relative and unambiguous.
  const trimmed = query.trim()
  if (!trimmed) {
    throw new Error('Enter a URL or file path.')
  }
  assertTabEntryPathHasNoControlCharacters(trimmed)
  if (trimmed.startsWith('/')) {
    throw new Error('Enter a relative file path.')
  }
  if (trimmed === '~' || trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    throw new Error('Home-relative paths are not supported here.')
  }
  if (/[\\/]$/.test(trimmed)) {
    throw new Error('Enter a file path, not a directory path.')
  }
  if (trimmed.split(/[\\/]/).some((segment) => segment.length === 0)) {
    throw new Error('File paths cannot contain empty segments.')
  }

  const normalized = trimmed.replace(/\\/g, '/')
  const segments = normalized.split('/')
  if (segments.some((segment) => segment === '.' || segment === '..')) {
    throw new Error('File paths cannot contain . or .. segments.')
  }
  if (segments.some((segment) => segment === '~')) {
    throw new Error('File paths cannot contain ~ segments.')
  }
  return normalized
}
