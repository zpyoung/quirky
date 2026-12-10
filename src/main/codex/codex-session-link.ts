import { linkSync, symlinkSync } from 'node:fs'
import { link, symlink } from 'node:fs/promises'

/**
 * Attempts a hardlink so resume sees one physical JSONL session log.
 */
export function tryHardlinkCodexSessionFile(sourcePath: string, targetPath: string): boolean {
  try {
    // Why: Codex resume ignores symlinked JSONL sessions, while a hardlink
    // preserves one physical log without copy divergence.
    linkSync(sourcePath, targetPath)
    return true
  } catch {
    return false
  }
}

/**
 * Links a session file with hardlink first and symlink fallback.
 */
export function linkCodexSessionFile(sourcePath: string, targetPath: string): boolean {
  if (tryHardlinkCodexSessionFile(sourcePath, targetPath)) {
    return true
  }
  try {
    // Why fallback: hardlinks keep sessions visible to Codex resume, but can
    // fail across volumes. A symlink is still better than a diverging copy.
    symlinkSync(sourcePath, targetPath, process.platform === 'win32' ? 'file' : undefined)
    return true
  } catch (error) {
    console.warn('[codex-session-bridge] Failed to link Codex session:', sourcePath, error)
  }
  return false
}

/** Async form for background passes; `existing` means another writer created the target first. */
export async function linkCodexSessionFileAsync(
  sourcePath: string,
  targetPath: string,
  hardlinkOnly = false
): Promise<'linked' | 'existing' | 'failed'> {
  try {
    await link(sourcePath, targetPath)
    return 'linked'
  } catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'EEXIST') {
      return 'existing'
    }
  }
  if (hardlinkOnly) {
    return 'failed'
  }
  try {
    await symlink(sourcePath, targetPath)
    return 'linked'
  } catch (error) {
    console.warn('[codex-session-bridge] Failed to link Codex session:', sourcePath, error)
    return 'failed'
  }
}
