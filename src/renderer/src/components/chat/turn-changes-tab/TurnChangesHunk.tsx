import type { RefObject } from 'react'
import { Checkbox } from '@/components/ui/checkbox'
import { cn } from '@/lib/utils'
import { translate } from '@/i18n/i18n'
import type { PatchContentLine, UnifiedPatchHunk } from '../../../../../shared/unified-patch-hunks'
import { isCitedLine, type CitedPassages } from '../cards/cited-patch-lines'
import { positionKeyed } from '../position-keyed'
import { hunkRangeWords, revertRangeWords } from './turn-changes-wording'

/** The lines a hunk changes, numbered as in the new file; a pure removal uses the old numbers. */
function changedRange(hunk: UnifiedPatchHunk): { first: number; last: number } {
  const added = hunk.lines.flatMap((line) =>
    line.kind === 'added' && line.newLine !== null ? [line.newLine] : []
  )
  const numbers =
    added.length > 0
      ? added
      : hunk.lines.flatMap((line) =>
          line.kind === 'removed' && line.oldLine !== null ? [line.oldLine] : []
        )
  return { first: numbers[0] ?? hunk.newStart, last: numbers.at(-1) ?? hunk.newStart }
}

/** Diff lines marked by a sign and a spoken word as well as by color. */
export function TurnChangesLines<Line extends Pick<PatchContentLine, 'kind' | 'text'>>({
  lines,
  isMarked,
  target
}: {
  lines: readonly Line[]
  isMarked?: (line: Line) => boolean
  /** The line to be able to scroll to. */
  target?: { line: Line | undefined; ref: RefObject<HTMLDivElement | null> }
}): React.JSX.Element {
  return (
    <div className="chat-diff max-h-96 overflow-auto font-mono text-chat-code scrollbar-sleek">
      {positionKeyed(lines).map(({ key, item: line }) => (
        <div
          key={key}
          ref={line === target?.line ? target.ref : undefined}
          aria-current={target && line === target.line ? 'true' : undefined}
          className={cn(
            'flex min-w-0 items-start pr-3',
            line.kind === 'added' && 'chat-diff-added',
            line.kind === 'removed' && 'chat-diff-removed',
            isMarked?.(line) && 'chat-diff-cited'
          )}
        >
          <span aria-hidden="true" className="w-6 shrink-0 select-none text-center">
            {line.kind === 'added' ? '+' : line.kind === 'removed' ? '−' : ''}
          </span>
          {line.kind !== 'context' && (
            <span className="sr-only">
              {line.kind === 'added'
                ? translate('components.chat.turnChanges.addedLine', 'Added line:')
                : translate('components.chat.turnChanges.removedLine', 'Removed line:')}
            </span>
          )}
          <span className="min-w-0 flex-1 whitespace-pre-wrap [overflow-wrap:anywhere]">
            {line.text}
          </span>
        </div>
      ))}
    </div>
  )
}

/** One change of a modified file, with a checkbox when it can be picked. */
export function TurnChangesHunk({
  path,
  hunk,
  selectable,
  selected,
  reverted,
  cited,
  target,
  onToggle
}: {
  path: string
  hunk: UnifiedPatchHunk
  selectable: boolean
  selected: boolean
  reverted: boolean
  cited: CitedPassages | null
  target: { line: PatchContentLine | undefined; ref: RefObject<HTMLDivElement | null> }
  onToggle: (hunkId: string, on: boolean) => void
}): React.JSX.Element {
  const { first, last } = changedRange(hunk)
  const range = hunkRangeWords(first, last)
  return (
    <div className="border-t border-border">
      <div className="px-3 py-1 text-xs text-muted-foreground">
        {reverted ? (
          <span>
            {translate('components.chat.turnChanges.rangeReverted', '{{range}}, reverted', {
              range
            })}
          </span>
        ) : selectable && hunk.complete ? (
          <label className="flex items-center gap-2">
            <Checkbox
              checked={selected}
              onCheckedChange={(checked) => onToggle(hunk.id, checked === true)}
              aria-label={revertRangeWords(first, last, path)}
            />
            <span>{range}</span>
          </label>
        ) : (
          <span>{range}</span>
        )}
        {!hunk.complete && (
          <p>
            {translate(
              'components.chat.turnChanges.hunkCut',
              "This change is cut short at the host's size limit, so it can't be reverted."
            )}
          </p>
        )}
      </div>
      <TurnChangesLines
        lines={hunk.lines}
        isMarked={(line) => isCitedLine(cited, line)}
        target={target}
      />
    </div>
  )
}
