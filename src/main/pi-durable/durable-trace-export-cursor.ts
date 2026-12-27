// The exporter's place in the committed frames. What a stored event does not say is not kept here.

import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { durableWriteTempPath, writeFileDurable } from '../durable-file-write'

const CURSOR_FILE = 'trace-export-cursor.json'

export type CursorState = { cursor: number; gap: number }

export function readCursorState(directory: string): CursorState {
  const file = join(directory, CURSOR_FILE)
  if (!existsSync(file)) {
    return { cursor: 0, gap: 0 }
  }
  try {
    const parsed: { cursor?: unknown; gap?: unknown } = JSON.parse(readFileSync(file, 'utf8'))
    const whole = (value: unknown): number =>
      typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : 0
    return { cursor: whole(parsed?.cursor), gap: whole(parsed?.gap) }
  } catch {
    return { cursor: 0, gap: 0 }
  }
}

export async function saveCursorState(directory: string, state: CursorState) {
  const file = join(directory, CURSOR_FILE)
  await writeFileDurable(
    durableWriteTempPath(file),
    file,
    JSON.stringify({ cursor: state.cursor, gap: state.gap }),
    0o600
  )
}
