import { useMemo } from 'react'
import { isCitedLine, type CitedPassages } from '@/components/chat/cards/cited-patch-lines'
import { useCitedLine } from '@/components/chat/cards/use-cited-line'
import { positionKeyed } from '@/components/chat/position-keyed'
import { cn } from '@/lib/utils'
import { parsePatchLines, type PatchContentLine } from '../../../../shared/unified-patch-hunks'

/** Every line of a patch as GitLab sent it, with its place in the file where it has one. */
function numberedLines(patch: string): { text: string; line: PatchContentLine | null }[] {
  const parsed = parsePatchLines(patch)
  let next = 0
  return patch.split('\n').map((text) => {
    const line = parsed[next]
    if (!line || (line.kind === 'hunk' ? line.text !== text : line.text !== text.slice(1))) {
      return { text, line: null }
    }
    next += 1
    return { text, line: line.kind === 'hunk' ? null : line }
  })
}

/** One file's patch, with the lines that a behavioral change cites marked. */
export function GitLabFilePatch({
  patch,
  cited
}: {
  patch: string
  cited: CitedPassages | null
}): React.JSX.Element {
  const rows = useMemo(() => numberedLines(patch), [patch])
  const lines = useMemo(() => rows.flatMap(({ line }) => line ?? []), [rows])
  const { line: citedLine, ref } = useCitedLine(cited, lines)
  return (
    <pre className="chat-diff max-h-80 overflow-auto whitespace-pre-wrap break-words px-3 py-2 font-mono text-[11px] leading-4 text-foreground scrollbar-sleek">
      {positionKeyed(rows).map(({ key, item: { text, line } }) => (
        <div
          key={key}
          ref={line && line === citedLine ? ref : undefined}
          aria-current={line && line === citedLine ? 'true' : undefined}
          className={cn(line && isCitedLine(cited, line) && 'chat-diff-cited')}
        >
          {text}
        </div>
      ))}
    </pre>
  )
}
