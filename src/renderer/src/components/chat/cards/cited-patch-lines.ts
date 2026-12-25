// Where the lines an analyzer cites are in a turn's patches.

import type { BehaviorPassage } from '../../../../../shared/behavior-review/behavior-review'
import type { PatchContentLine, UnifiedPatchHunk } from '../../../../../shared/unified-patch-hunks'

/** The passages of one change to show in one file's patch. A new object shows them again. */
export type CitedPassages = {
  path: string
  passages: readonly BehaviorPassage[]
  /** Told when the diff holds none of the lines, or can't read or mark them. */
  onMissing: () => void
}

function isIn(passage: BehaviorPassage, line: Pick<PatchContentLine, 'oldLine' | 'newLine'>) {
  const number = passage.side === 'before' ? line.oldLine : line.newLine
  return number !== null && number >= passage.line && number <= passage.endLine
}

export function isCitedLine(cited: CitedPassages | null, line: PatchContentLine): boolean {
  return cited?.passages.some((passage) => isIn(passage, line)) === true
}

/** The line to bring on screen: one the turn changed if any passage has one, else any cited line. */
export function firstCitedLine<Line extends PatchContentLine>(
  cited: Pick<CitedPassages, 'passages'>,
  lines: readonly Line[]
): Line | undefined {
  const changed = lines.filter((line) => line.kind !== 'context')
  for (const among of [changed, lines]) {
    for (const passage of cited.passages) {
      const found = among.find((line) => isIn(passage, line))
      if (found) {
        return found
      }
    }
  }
  return undefined
}

export type HunkPlace = Pick<
  UnifiedPatchHunk,
  'id' | 'oldStart' | 'oldCount' | 'newStart' | 'newCount'
>

function overlaps({ side, line, endLine }: BehaviorPassage, hunk: HunkPlace): boolean {
  const [start, count] =
    side === 'before' ? [hunk.oldStart, hunk.oldCount] : [hunk.newStart, hunk.newCount]
  return line < start + count && endLine >= start
}

/** Whether every change the passages lie in was reverted, as far as the read patches show. */
export function arePassagesReverted(
  passages: readonly BehaviorPassage[],
  {
    isFileReverted,
    hunksOf,
    reverted
  }: {
    isFileReverted: (path: string) => boolean
    /** A file's hunks, once something has read its patch. */
    hunksOf: (path: string) => readonly HunkPlace[] | undefined
    reverted: ReadonlySet<string>
  }
): boolean {
  const taken = passages.flatMap((passage) =>
    isFileReverted(passage.path)
      ? [true]
      : (hunksOf(passage.path) ?? [])
          .filter((hunk) => overlaps(passage, hunk))
          .map((hunk) => reverted.has(hunk.id))
  )
  return taken.length > 0 && taken.every(Boolean)
}
