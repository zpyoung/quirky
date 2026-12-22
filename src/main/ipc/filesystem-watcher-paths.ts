import * as path from 'node:path'
import { normalizeRuntimePathForComparison } from '../../shared/cross-platform-path'

// ── Path normalization ───────────────────────────────────────────────

export function getLocalWatcherRoot(rootPath: string): { key: string; path: string } {
  const normalizedPath = path.resolve(rootPath)
  return {
    key: normalizeRuntimePathForComparison(normalizedPath),
    path: normalizedPath
  }
}

export function normalizeWatcherEventPath(eventPath: string): string {
  return path.resolve(eventPath)
}

export function getRemoteWatcherKey(connectionId: string, worktreePath: string): string {
  return JSON.stringify([connectionId, normalizeRuntimePathForComparison(worktreePath)])
}

export function getRemoteWatcherKeyConnectionId(key: string): string | undefined {
  try {
    const parsed: unknown = JSON.parse(key)
    return Array.isArray(parsed) && typeof parsed[0] === 'string' ? parsed[0] : undefined
  } catch {
    return undefined
  }
}
