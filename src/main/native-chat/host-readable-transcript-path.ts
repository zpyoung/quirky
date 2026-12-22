import { access } from 'node:fs/promises'

let getAdditionalCodexHomePaths: (() => readonly string[]) | undefined

export function configureHostReadableTranscriptPathSources(options: {
  getAdditionalCodexHomePaths?: () => readonly string[]
}): void {
  getAdditionalCodexHomePaths = options.getAdditionalCodexHomePaths
}

/** The extra Codex homes this host reads directly. */
export function hostAdditionalCodexHomePaths(): readonly string[] {
  return getAdditionalCodexHomePaths?.() ?? []
}

export function resetHostReadableTranscriptPathSourcesForTests(): void {
  getAdditionalCodexHomePaths = undefined
}

/** The hook-reported transcript path when this host has that file, else null. */
export async function toHostReadableTranscriptPath(
  transcriptPath: string,
  signal?: AbortSignal
): Promise<string | null> {
  const path = transcriptPath.trim()
  if (!path) {
    return null
  }
  signal?.throwIfAborted()
  const exists = await access(path).then(
    () => true,
    () => false
  )
  signal?.throwIfAborted()
  return exists ? path : null
}
