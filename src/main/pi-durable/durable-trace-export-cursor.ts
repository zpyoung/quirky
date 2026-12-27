// The exporter's place in the committed frames, plus the spend revisions that have not settled
// yet. Those survive a restart so a late settlement carries the next revision, never a fresh one.

import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { durableWriteTempPath, writeFileDurable } from '../durable-file-write'

const CURSOR_FILE = 'trace-export-cursor.json'
const MAX_PENDING_USAGE = 1024
const MAX_SNAPSHOT_LENGTH = 1024

export type PendingUsage = { revision: number; snapshot: string; turn: string | null }
export type CursorState = {
  cursor: number
  gap: number
  // oxlint-disable-next-line typescript/consistent-indexed-object-style
  usage: { [attempt: string]: PendingUsage }
}

export function readCursorState(directory: string): CursorState {
  const file = join(directory, CURSOR_FILE)
  if (!existsSync(file)) {
    return { cursor: 0, gap: 0, usage: Object.create(null) }
  }
  try {
    const parsed: { cursor?: unknown; gap?: unknown; usage?: unknown } = JSON.parse(
      readFileSync(file, 'utf8')
    )
    const whole = (value: unknown): number =>
      typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : 0
    const usage: CursorState['usage'] = Object.create(null)
    if (
      parsed?.usage !== null &&
      typeof parsed?.usage === 'object' &&
      !Array.isArray(parsed.usage)
    ) {
      for (const [attempt, held] of Object.entries(parsed.usage).slice(-MAX_PENDING_USAGE)) {
        if (
          held === null ||
          typeof held !== 'object' ||
          !('revision' in held) ||
          !('snapshot' in held) ||
          !('turn' in held)
        ) {
          continue
        }
        if (
          typeof held.revision === 'number' &&
          Number.isSafeInteger(held.revision) &&
          held.revision > 0 &&
          typeof held.snapshot === 'string' &&
          held.snapshot.length > 0 &&
          MAX_SNAPSHOT_LENGTH >= held.snapshot.length &&
          (held.turn === null || held.turn === undefined || typeof held.turn === 'string')
        ) {
          usage[attempt] = {
            revision: held.revision,
            snapshot: held.snapshot,
            turn: typeof held.turn === 'string' ? held.turn : null
          }
        }
      }
    }
    return { cursor: whole(parsed?.cursor), gap: whole(parsed?.gap), usage }
  } catch {
    return { cursor: 0, gap: 0, usage: Object.create(null) }
  }
}

export async function saveCursorState(directory: string, state: CursorState): Promise<void> {
  const file = join(directory, CURSOR_FILE)
  const saved: { cursor: number; gap: number; usage?: CursorState['usage'] } = {
    cursor: state.cursor,
    gap: state.gap
  }
  if (Object.keys(state.usage).length > 0) {
    saved.usage = state.usage
  }
  await writeFileDurable(durableWriteTempPath(file), file, JSON.stringify(saved), 0o600)
}
