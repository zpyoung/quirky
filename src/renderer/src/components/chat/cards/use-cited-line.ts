import { useEffect, useMemo, useRef, type RefObject } from 'react'
import type { PatchContentLine } from '../../../../../shared/unified-patch-hunks'
import { firstCitedLine, type CitedPassages } from './cited-patch-lines'

/** Brings the cited line of a patch on screen, and leaves focus where the reader has it. */
export function useCitedLine<Line extends PatchContentLine>(
  cited: CitedPassages | null,
  lines: readonly Line[] | null
): { line: Line | undefined; ref: RefObject<HTMLDivElement | null> } {
  const ref = useRef<HTMLDivElement | null>(null)
  const line = useMemo(
    () => (cited && lines ? firstCitedLine(cited, lines) : undefined),
    [cited, lines]
  )
  useEffect(() => {
    if (!cited || !lines) {
      return
    }
    if (line) {
      ref.current?.scrollIntoView?.({ block: 'center' })
    } else {
      cited.onMissing()
    }
  }, [cited, line, lines])
  return { line, ref }
}
