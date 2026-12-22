import { existsSync } from 'node:fs'
import { cp, mkdir, readdir, rename, stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'

export type SpeechModelCacheDir = {
  modelsDir: string
  migrationSourceDir: string | null
}

export function getSpeechModelCacheDirCandidates(
  requestedModelsDir: string
): SpeechModelCacheDir[] {
  return [{ modelsDir: requestedModelsDir, migrationSourceDir: null }]
}

async function copyMissingCacheEntry(sourcePath: string, targetPath: string): Promise<void> {
  const sourceStat = await stat(sourcePath)
  if (sourceStat.isDirectory()) {
    await mkdir(targetPath, { recursive: true })
    for (const entry of await readdir(sourcePath, { withFileTypes: true })) {
      await copyMissingCacheEntry(join(sourcePath, entry.name), join(targetPath, entry.name))
    }
    return
  }

  if (existsSync(targetPath)) {
    return
  }

  // Atomic promotion prevents interrupted copies from passing existence-only validation.
  const tempPath = `${targetPath}.partial`
  await cp(sourcePath, tempPath, { force: true })
  await rename(tempPath, targetPath)
}

export async function migrateSpeechModelCacheIfNeeded(
  sourceDir: string | null,
  targetDir: string
): Promise<void> {
  if (!sourceDir || resolve(sourceDir) === resolve(targetDir) || !existsSync(sourceDir)) {
    return
  }

  try {
    for (const entry of await readdir(sourceDir, { withFileTypes: true })) {
      await copyMissingCacheEntry(join(sourceDir, entry.name), join(targetDir, entry.name))
    }
  } catch (error) {
    console.warn('[speech] Failed to migrate speech model cache to ASCII path:', error)
  }
}
