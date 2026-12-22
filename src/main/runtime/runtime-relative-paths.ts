import { posix } from 'node:path'

export function joinWorktreeRelativePath(rootPath: string, relativePath: string): string {
  const normalizedRelativePath = relativePath
  return posix.join(rootPath, ...normalizedRelativePath.split('/'))
}

export function normalizeRuntimeRelativePath(relativePath: string, rootPath?: string): string {
  const path = rootPath !== undefined ? relativePath : relativePath.replace(/\\/g, '/')
  const normalized = path.replace(/\/+$/, '')
  if (normalized === '') {
    return ''
  }
  if (!isSafeRuntimeRelativePath(normalized)) {
    throw new Error('invalid_relative_path')
  }
  return normalized
}

function isSafeRuntimeRelativePath(relativePath: string): boolean {
  if (relativePath.startsWith('/') || /^[a-zA-Z]:[\\/]/.test(relativePath)) {
    return false
  }
  const parts = relativePath.split('/')
  return parts.every((part) => part !== '' && part !== '.' && part !== '..')
}
