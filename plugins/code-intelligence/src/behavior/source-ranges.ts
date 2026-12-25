import type { SourceRange } from '../extraction/module-facts'

/** Whether one position comes before another, or is the same. */
function reaches(line: number, column: number, other: number, otherColumn: number): boolean {
  return line < other || (line === other && column <= otherColumn)
}

export function encloses(outer: SourceRange, inner: SourceRange): boolean {
  return (
    reaches(outer[0], outer[1], inner[0], inner[1]) &&
    reaches(inner[2], inner[3], outer[2], outer[3])
  )
}

export function overlaps(a: SourceRange, b: SourceRange): boolean {
  return reaches(a[0], a[1], b[2], b[3]) && reaches(b[0], b[1], a[2], a[3])
}

export function sameEnd(a: SourceRange, b: SourceRange): boolean {
  return a[2] === b[2] && a[3] === b[3]
}
