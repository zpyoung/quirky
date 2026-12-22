// Reads one file's unified patch, for display and as the hunks a revert names. The host and the
// client both derive hunk ids here, so this has to run in a browser and in Node alike.

import { sha256 } from './sha256'

export type PatchLine =
  | { kind: 'hunk'; text: string }
  | {
      kind: 'context' | 'added' | 'removed'
      text: string
      oldLine: number | null
      newLine: number | null
    }

export type PatchContentLine = Exclude<PatchLine, { kind: 'hunk' }>

export type UnifiedPatchHunk = {
  id: string
  header: string
  oldStart: number
  oldCount: number
  newStart: number
  newCount: number
  /** Each side's text with its line endings, so joining it gives that span exactly. */
  oldLines: string[]
  newLines: string[]
  lines: PatchContentLine[]
  /** False when the patch ends before the hunk does, so the id matches nothing on the host. */
  complete: boolean
}

const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/

/** A unified diff as display lines with their line numbers; file headers and `\ No newline` notes
 *  are left out. A removed line has only an old number, an added line only a new one. */
export function parsePatchLines(patch: string): PatchLine[] {
  const lines: PatchLine[] = []
  let oldLine = 0
  let newLine = 0
  let inHunk = false
  for (const raw of patch.split('\n')) {
    const header = HUNK_HEADER.exec(raw)
    if (header) {
      oldLine = Number(header[1])
      newLine = Number(header[3])
      inHunk = true
      lines.push({ kind: 'hunk', text: raw })
      continue
    }
    if (!inHunk || raw.startsWith('\\')) {
      continue
    }
    const marker = raw.charAt(0)
    if (marker === '+') {
      lines.push({ kind: 'added', text: raw.slice(1), oldLine: null, newLine })
      newLine += 1
    } else if (marker === '-') {
      lines.push({ kind: 'removed', text: raw.slice(1), oldLine, newLine: null })
      oldLine += 1
    } else if (marker === ' ') {
      lines.push({ kind: 'context', text: raw.slice(1), oldLine, newLine })
      oldLine += 1
      newLine += 1
    }
  }
  return lines
}

/** A hunk's identity: the same change at the same place in the old file, wherever it now lands. */
export function unifiedPatchHunkId(
  path: string,
  oldStart: number,
  oldLines: readonly string[],
  newLines: readonly string[]
): string {
  const encoded = JSON.stringify([path, oldStart, oldLines, newLines])
  const digest = sha256(new TextEncoder().encode(encoded))
  return Array.from(digest.subarray(0, 8), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

/** The hunks of one file's patch; `path` is the file's `turn-changes` path. Pass `truncated` for a
 *  patch that was cut short, so a half-read last line does not count as a whole hunk. */
export function parseUnifiedPatchHunks(
  path: string,
  patch: string,
  options?: { truncated?: boolean }
): UnifiedPatchHunk[] {
  const rows = patch.split('\n')
  if (rows.at(-1) === '') {
    rows.pop()
  }
  const cutMidLine = options?.truncated === true && !patch.endsWith('\n')
  const hunks: UnifiedPatchHunk[] = []
  for (let index = 0; index < rows.length; index += 1) {
    const headerRow = rows[index] ?? ''
    const header = HUNK_HEADER.exec(headerRow)
    if (!header) {
      continue
    }
    const oldStart = Number(header[1])
    const oldCount = Number(header[2] ?? 1)
    const newStart = Number(header[3])
    const newCount = Number(header[4] ?? 1)
    const oldLines: string[] = []
    const newLines: string[] = []
    const body = [headerRow]
    // The sides the previous row went to, which a `\ No newline` note applies to.
    let sides: string[][] = []
    while (index + 1 < rows.length) {
      const next = rows[index + 1] ?? ''
      if (next.startsWith('\\')) {
        for (const side of sides) {
          side.push((side.pop() ?? '').replace(/\n$/, ''))
        }
        index += 1
        continue
      }
      if (oldLines.length >= oldCount && newLines.length >= newCount) {
        break
      }
      // git's diff.suppressBlankEmpty writes a blank context line without its marker.
      const row = next === '' ? ' ' : next
      const marker = row.charAt(0)
      if (marker === ' ') {
        sides = [oldLines, newLines]
      } else if (marker === '-') {
        sides = [oldLines]
      } else if (marker === '+') {
        sides = [newLines]
      } else {
        break
      }
      for (const side of sides) {
        side.push(`${row.slice(1)}\n`)
      }
      body.push(row)
      index += 1
    }
    hunks.push({
      id: unifiedPatchHunkId(path, oldStart, oldLines, newLines),
      header: headerRow,
      oldStart,
      oldCount,
      newStart,
      newCount,
      oldLines,
      newLines,
      lines: parsePatchLines(body.join('\n')).filter((line) => line.kind !== 'hunk'),
      complete:
        oldLines.length === oldCount &&
        newLines.length === newCount &&
        !(cutMidLine && index === rows.length - 1)
    })
  }
  return hunks
}
