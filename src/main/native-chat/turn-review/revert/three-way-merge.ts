import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { FILE_OUTCOME_CURRENT_MAX_BYTES } from '../../../../shared/turn-changes-review'
import { gitExecFileAsyncBuffer } from '../../../git/runner'
import { REVERT_MAX_FILE_BYTES } from './turn-tree-version'

export type ThreeWayMerge =
  | { conflict: false; text: string }
  /** `around` is what `ours` holds where the two changes meet. */
  | { conflict: true; around: string }

// long enough that no line of a real file reads as a marker
const MARKER_SIZE = 32
const OURS = '<'.repeat(MARKER_SIZE)
const BASE = '|'.repeat(MARKER_SIZE)
const SPLIT = '='.repeat(MARKER_SIZE)
const THEIRS = '>'.repeat(MARKER_SIZE)
const CONTEXT_LINES = 3

/** `ours` with the changes from `base` to `theirs`. Throws when git fails; a conflict is only ever
 *  git's own count of one. */
export async function threeWayMerge(
  ours: string,
  base: string,
  theirs: string
): Promise<ThreeWayMerge> {
  // the usual case, and a large revert must finish while the windows still hold their saves
  if (ours === base) {
    return { conflict: false, text: theirs }
  }
  const dir = await mkdtemp(join(tmpdir(), 'quirky-revert-merge-'))
  try {
    await Promise.all(
      Object.entries({ ours, base, theirs }).map(([name, text]) =>
        writeFile(join(dir, name), text, 'utf8')
      )
    )
    const { stdout } = await gitExecFileAsyncBuffer(
      ['merge-file', '-p', `--marker-size=${MARKER_SIZE}`, 'ours', 'base', 'theirs'],
      { cwd: dir, maxBuffer: REVERT_MAX_FILE_BYTES * 4 }
    )
    return { conflict: false, text: stdout.toString('utf8') }
  } catch (error) {
    const merged = conflictedOutput(error)
    if (merged === null) {
      throw error
    }
    return { conflict: true, around: oursAroundConflicts(merged) }
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined)
  }
}

/** The output of a merge-file run that ended with a conflict count (1 to 127), else null. */
function conflictedOutput(error: unknown): string | null {
  if (typeof error !== 'object' || error === null || !('code' in error) || !('stdout' in error)) {
    return null
  }
  const { code, stdout } = error
  const killed = 'signal' in error && Boolean(error.signal)
  return typeof code === 'number' && code > 0 && code <= 127 && !killed && Buffer.isBuffer(stdout)
    ? stdout.toString('utf8')
    : null
}

function oursAroundConflicts(merged: string): string {
  const lines: { text: string; conflicted: boolean }[] = []
  let side: 'both' | 'ours' | 'other' = 'both'
  for (const text of merged.match(/[^\n]*\n|[^\n]+$/g) ?? []) {
    if (text.startsWith(OURS)) {
      side = 'ours'
    } else if (side !== 'both' && (text.startsWith(BASE) || text.startsWith(SPLIT))) {
      side = 'other'
    } else if (side !== 'both' && text.startsWith(THEIRS)) {
      side = 'both'
    } else if (side !== 'other') {
      lines.push({ text, conflicted: side === 'ours' })
    }
  }
  const shown = lines.map((_, index) =>
    lines
      .slice(Math.max(0, index - CONTEXT_LINES), index + CONTEXT_LINES + 1)
      .some((line) => line.conflicted)
  )
  const excerpt = lines
    .map((line, index) => (shown[index] ? line.text : shown[index - 1] ? '…\n' : ''))
    .join('')
  const head = Buffer.from(excerpt, 'utf8').subarray(0, FILE_OUTCOME_CURRENT_MAX_BYTES - 3)
  return head.toString('utf8').replace(/�$/, '')
}
