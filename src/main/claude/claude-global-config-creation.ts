import { randomUUID } from 'node:crypto'
import { linkSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { lock } from 'proper-lockfile'
import { isDefinitiveAbsence } from '../../shared/definitive-filesystem-absence'
import { filesystemErrorCode } from '../fork-heimdall/filesystem-error-code'
import { parseWslUncPath } from '../../shared/wsl-paths'

// Quirky must never break Claude's lock; large enough that proper-lockfile never judges it stale.
const NEVER_STALE_MS = 2 ** 30
const LOCK_RETRIES = { retries: 4, factor: 2, minTimeout: 50, maxTimeout: 250 }

/** Claude names a backup to restore only while its config is missing, in its backups folder or beside the file. */
function hasClaudeConfigBackup(configFile: string): boolean {
  const folder = dirname(configFile)
  const prefix = `${basename(configFile)}.backup`
  return [folder, join(folder, 'backups'), join(folder, '.claude', 'backups')].some((dir) => {
    try {
      return readdirSync(dir).some((name) => name.startsWith(prefix))
    } catch {
      return false
    }
  })
}

function isHardLinkUnsupported(error: unknown): boolean {
  const code = filesystemErrorCode(error)
  return code === 'ENOTSUP' || code === 'EOPNOTSUPP' || code === 'ENOSYS' || code === 'EPERM'
}

/**
 * Call within the keyed serialization for `configFile`. Never replaces a config Claude creates
 * meanwhile ('exists'), nor creates its folder.
 */
export async function createClaudeGlobalConfig(
  configFile: string,
  config: Record<string, unknown>
): Promise<'updated' | 'exists' | 'missing-config' | 'locked'> {
  if (parseWslUncPath(configFile) || hasClaudeConfigBackup(configFile)) {
    return 'missing-config'
  }
  const staged = `${configFile}.quirky-trust-${randomUUID()}.tmp`
  try {
    try {
      // Claude creates its config owner-only.
      writeFileSync(staged, `${JSON.stringify(config, null, 2)}\n`, { flag: 'wx', mode: 0o600 })
    } catch (error) {
      if (isDefinitiveAbsence(error)) {
        return 'missing-config'
      }
      throw error
    }
    let release: () => Promise<void>
    try {
      release = await lock(configFile, {
        lockfilePath: `${configFile}.lock`,
        realpath: false,
        stale: NEVER_STALE_MS,
        retries: LOCK_RETRIES,
        onCompromised: () => {}
      })
    } catch {
      return 'locked'
    }
    try {
      // a hard link publishes the whole file at once and refuses a name that is taken
      linkSync(staged, configFile)
      return 'updated'
    } catch (error) {
      if (filesystemErrorCode(error) === 'EEXIST') {
        return 'exists'
      }
      // without hard links (FAT/exFAT) there is no create-without-replace; leave it to Claude
      if (isHardLinkUnsupported(error)) {
        return 'missing-config'
      }
      throw error
    } finally {
      await release().catch(() => {})
    }
  } finally {
    rmSync(staged, { force: true })
  }
}
