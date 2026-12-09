import { existsSync, renameSync } from 'node:fs'
import { rename, rm } from 'node:fs/promises'

export function previousSpeechModelDir(modelDir: string): string {
  return `${modelDir}.previous`
}

export function hasOrRestoreSpeechModelDir(modelDir: string): boolean {
  if (existsSync(modelDir)) {
    return true
  }
  const previousDir = previousSpeechModelDir(modelDir)
  if (!existsSync(previousDir)) {
    return false
  }
  try {
    // Keep recovery and the caller's file checks in the same turn.
    renameSync(previousDir, modelDir)
  } catch (error) {
    if (!existsSync(modelDir)) {
      console.error('[speech] Failed to restore the previous model files:', error)
      return false
    }
  }
  return true
}

export async function swapInSpeechModelDir(stagingDir: string, modelDir: string): Promise<void> {
  const previousDir = previousSpeechModelDir(modelDir)
  // With no modelDir, previousDir is the old copy an interrupted swap left; keep it until the new one is in.
  if (existsSync(modelDir)) {
    await rm(previousDir, { recursive: true, force: true })
    await rename(modelDir, previousDir)
  }
  try {
    await rename(stagingDir, modelDir)
  } catch (error) {
    hasOrRestoreSpeechModelDir(modelDir)
    throw error
  }
  await rm(previousDir, { recursive: true, force: true }).catch(() => undefined)
}
