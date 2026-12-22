import { transcriptFileStat } from './transcript-fs-access'

export async function transcriptWatcherPathIsInstallable(filePath: string): Promise<boolean> {
  try {
    await transcriptFileStat(filePath)
    return true
  } catch {
    return false
  }
}
