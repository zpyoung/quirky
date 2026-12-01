import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { nativeChatScratchFolderFor } from '../native-chat-scratch-folder'

const HANDOFFS_DIR_NAME = 'handoffs'
const UNSAFE_FILE_NAME_CHARS = /[^A-Za-z0-9._-]/g

export type HandoffTranscriptTarget = {
  stateDirectory: string
  sessionId: string
  /** The switch journal item the handoff belongs to; names the file. */
  switchItemId: string
}

/**
 * Where a switch's full transcript lives: `<chat scratch folder>/handoffs/<switch item id>.md`.
 * Pure, so the handoff can name the file before it exists.
 */
export function handoffTranscriptPath(target: HandoffTranscriptTarget): string {
  const fileName = `${target.switchItemId.replace(UNSAFE_FILE_NAME_CHARS, '_')}.md`
  return resolve(
    join(
      nativeChatScratchFolderFor(target.stateDirectory, target.sessionId),
      HANDOFFS_DIR_NAME,
      fileName
    )
  )
}

/** Writes the full transcript of a handoff and returns its absolute path. Owner-only access. */
export async function writeHandoffTranscript(
  target: HandoffTranscriptTarget & { text: string }
): Promise<string> {
  const path = handoffTranscriptPath(target)
  await mkdir(dirname(path), { recursive: true, mode: 0o700 })
  await writeFile(path, target.text, { encoding: 'utf8', mode: 0o600 })
  return path
}
