import React from 'react'
import { translate } from '@/i18n/i18n'
import { cn } from '@/lib/utils'
import { attentionToneClassName, type AttentionTone } from './attention-tone'
import { useCollapsedProjectGroupAttention } from './folded-attention'

export function foldedAttentionLabel(count: number): string {
  return count === 1
    ? translate(
        'auto.components.sidebar.FoldedAttentionCount.needsYou_one',
        '{{count}} needs attention',
        {
          count
        }
      )
    : translate(
        'auto.components.sidebar.FoldedAttentionCount.needsYou_other',
        '{{count}} need attention',
        {
          count
        }
      )
}

/** A count that pairs the tone with a number, so amber versus red is never the only signal. */
export function FoldedAttentionCount({
  count,
  tone,
  className
}: {
  count: number
  tone: AttentionTone
  className?: string
}): React.JSX.Element {
  return (
    <span
      data-folded-attention={tone}
      title={foldedAttentionLabel(count)}
      className={cn(
        'inline-flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full border px-1 text-[10px] font-semibold leading-none tabular-nums',
        attentionToneClassName(tone),
        className
      )}
    >
      <span aria-hidden>{count}</span>
      <span className="sr-only">{foldedAttentionLabel(count)}</span>
    </span>
  )
}

/** The count on a collapsed project group's header; absent while the group is open or quiet. */
export function CollapsedProjectGroupAttention({
  groupId,
  collapsed
}: {
  groupId: string | undefined
  collapsed: boolean
}): React.JSX.Element | null {
  const { count, tone } = useCollapsedProjectGroupAttention(groupId, collapsed)
  if (!collapsed || count === 0 || tone === null) {
    return null
  }
  return <FoldedAttentionCount count={count} tone={tone} className="mr-1" />
}
