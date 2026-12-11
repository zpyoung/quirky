import type { PRCommentAnchor } from '../../../../shared/github/comment-types'

export function makePRCommentAnchor(args: {
  commit: string
  hunk: string
  side: 'LEFT' | 'RIGHT'
  line: number
  startLine: number | null
}): PRCommentAnchor | undefined {
  const { commit, hunk, side, line } = args
  const startLine = args.startLine ?? line
  if (
    !/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/i.test(commit) ||
    startLine < 1 ||
    startLine > line ||
    line - startLine > 100 ||
    hunk.length > 64_000
  ) {
    return undefined
  }
  const lines = hunk.split('\n')
  const header = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(lines[0])
  if (!header) {
    return undefined
  }
  let oldLine = Number(header[1])
  let newLine = Number(header[2])
  let rangeStartFound = false
  let rangeEndFound = false
  const rows: PRCommentAnchor['rows'] = []
  for (let index = 1; index < lines.length; index++) {
    const text = lines[index]
    const marker = text[0]
    if (marker !== '+' && marker !== '-' && marker !== ' ') {
      if (marker === '@') {
        break
      }
      continue
    }
    const before = marker === '+' ? null : oldLine++
    const after = marker === '-' ? null : newLine++
    const target = side === 'LEFT' ? before : after
    rangeStartFound ||= target === startLine
    rangeEndFound ||= target === line
    const position = side === 'LEFT' ? (before ?? oldLine) : (after ?? newLine)
    if (position >= startLine - 3 && position <= line + 3) {
      if (rows.length >= 160) {
        return undefined
      }
      rows.push({
        before,
        after,
        text: text.slice(1, 513),
        kind: marker === '-' ? 'removed' : marker === '+' ? 'added' : 'context'
      })
    }
  }
  return rangeStartFound && rangeEndFound ? { commit, side, startLine, line, rows } : undefined
}
