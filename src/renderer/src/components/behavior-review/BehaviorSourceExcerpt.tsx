import { useEffect, useState } from 'react'
import { translate } from '@/i18n/i18n'
import type { BehaviorPassage } from '../../../../shared/behavior-review/behavior-review'

const LINES_AROUND = 3

/** Reads lines of one of the two versions from the host that holds them; null when it can't. */
export type BehaviorSourceReader = (
  passage: BehaviorPassage
) => Promise<{ firstLine: number; lines: string[] } | null>

type Loaded = { of: BehaviorPassage; source: Awaited<ReturnType<BehaviorSourceReader>> }

/** The cited lines as they were in one version, for source that no diff on screen holds. */
export function BehaviorSourceExcerpt({
  passage,
  read
}: {
  passage: BehaviorPassage
  read: BehaviorSourceReader
}): React.JSX.Element {
  const [loaded, setLoaded] = useState<Loaded | null>(null)
  useEffect(() => {
    let current = true
    void read({
      ...passage,
      line: Math.max(1, passage.line - LINES_AROUND),
      endLine: passage.endLine + LINES_AROUND
    })
      .catch(() => null)
      .then((source) => {
        if (current) {
          setLoaded({ of: passage, source })
        }
      })
    return () => {
      current = false
    }
  }, [passage, read])
  const { side, path } = passage
  const title =
    side === 'before'
      ? translate('components.behaviorReview.source.before', 'Source before: {{path}}', { path })
      : translate('components.behaviorReview.source.after', 'Source after: {{path}}', { path })
  const source = loaded?.of === passage ? loaded.source : undefined
  return (
    <figure className="min-w-0 overflow-hidden rounded-md border border-border">
      <figcaption className="truncate border-b border-border px-3 py-1 text-xs text-muted-foreground">
        {title}
      </figcaption>
      {source ? (
        <div className="chat-diff max-h-96 overflow-auto font-mono text-chat-code scrollbar-sleek">
          {source.lines.map((text, at) => {
            const line = source.firstLine + at
            const cited = line >= passage.line && line <= passage.endLine
            return (
              <div key={line} className={cited ? 'chat-diff-cited flex' : 'flex'}>
                <span className="w-10 shrink-0 select-none pr-2 text-right text-muted-foreground">
                  {line}
                </span>
                <span className="min-w-0 flex-1 whitespace-pre-wrap [overflow-wrap:anywhere]">
                  {text}
                </span>
              </div>
            )
          })}
        </div>
      ) : (
        <p className="px-3 py-2 text-xs text-muted-foreground">
          {source === undefined
            ? translate('components.behaviorReview.source.loading', 'Loading source')
            : translate('components.behaviorReview.source.gone', 'This source can’t be shown.')}
        </p>
      )}
    </figure>
  )
}
