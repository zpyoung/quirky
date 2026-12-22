import { randomUUID } from 'node:crypto'
import { chmod, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

type ExistingScript = { exists: false } | { exists: true; content: Buffer | null }

function isMissingPathError(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT'
}

async function readExistingScript(scriptPath: string): Promise<ExistingScript> {
  try {
    return { exists: true, content: await readFile(scriptPath) }
  } catch (error) {
    if (isMissingPathError(error)) {
      return { exists: false }
    }
    try {
      await stat(scriptPath)
      return { exists: true, content: null }
    } catch (statError) {
      if (isMissingPathError(statError)) {
        return { exists: false }
      }
      throw error
    }
  }
}

async function scriptStillExists(scriptPath: string): Promise<boolean> {
  try {
    await stat(scriptPath)
    return true
  } catch (error) {
    if (isMissingPathError(error)) {
      return false
    }
    throw error
  }
}

// Why: refresh must not block Electron's main thread or create state for an absent CLI.
export async function refreshManagedScriptIfPresent(
  scriptPath: string,
  content: string | Buffer
): Promise<boolean> {
  const existing = await readExistingScript(scriptPath)
  if (!existing.exists) {
    return false
  }
  if (existing.exists && existing.content?.equals(Buffer.from(content))) {
    await chmod(scriptPath, 0o755)
    return true
  }

  const tmpPath = join(dirname(scriptPath), `.${Date.now()}-${randomUUID()}.tmp`)
  try {
    await writeFile(tmpPath, content, 'utf-8')
    await chmod(tmpPath, 0o755)
    if (!(await scriptStillExists(scriptPath))) {
      return false
    }
    await rename(tmpPath, scriptPath)
    return true
  } finally {
    await rm(tmpPath, { force: true }).catch(() => undefined)
  }
}
