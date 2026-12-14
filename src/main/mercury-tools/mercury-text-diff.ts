import { diffLines } from 'diff'

/** The exact line diff a proposal shows: `+ ` added, `- ` removed, two spaces unchanged. */
export function mercuryTextDiff(before: string, after: string): string[] {
  return diffLines(before, after).flatMap((part) => {
    const mark = part.added ? '+ ' : part.removed ? '- ' : '  '
    return part.value
      .replace(/\n$/, '')
      .split('\n')
      .map((line) => `${mark}${line}`)
  })
}
