import { useState } from 'react'
import { Check, CircleHelp } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import type { InboxItem } from '../../../../../shared/avatar/avatar-types'
import { DecisionDetailSheet } from '../../fork-workstreams/DecisionDetailSheet'
import { AvatarFloorItemSheet } from '../AvatarFloorItemSheet'
import { avatarItemControls } from './avatar-item-controls'
import {
  avatarFloorBadgeText,
  avatarItemKindLabel,
  avatarItemTitle,
  useAvatarHostName
} from './avatar-item-labels'
import { AvatarItemAnswerControls } from './AvatarItemAnswerControls'

type Detail =
  | { kind: 'decision'; workstreamId: string; decisionId: string }
  | { kind: 'item'; item: InboxItem }

type SourceGroup = 'workstream' | 'watcher' | 'loop' | 'ask' | 'other'

function sourceGroupOf(kind: InboxItem['kind']): SourceGroup {
  switch (kind) {
    case 'workstream-decision':
    case 'workstream-escalation':
      return 'workstream'
    case 'heimdall-approval':
    case 'heimdall-escalation':
      return 'watcher'
    case 'loop-cap':
    case 'loop-needs-you':
    case 'loop-paused':
      return 'loop'
    case 'ask':
      return 'ask'
    case 'failed':
    case 'finished':
    case 'reopened':
    case 'permission':
    case 'chat-prompt':
    case 'approval':
    case 'agent-finished':
    case 'ci-failing':
    case 'pr-ready':
    case 'pr-merged':
      return 'other'
  }
}

function sourceGroupLabel(group: SourceGroup, count: number): string {
  const one = count === 1
  switch (group) {
    case 'workstream':
      return one
        ? translate('components.avatar.blocks.batch.workstream_one', '{{count}} workstream', {
            count
          })
        : translate('components.avatar.blocks.batch.workstream_other', '{{count}} workstreams', {
            count
          })
    case 'watcher':
      return one
        ? translate('components.avatar.blocks.batch.watcher_one', '{{count}} watcher', { count })
        : translate('components.avatar.blocks.batch.watcher_other', '{{count}} watchers', { count })
    case 'loop':
      return one
        ? translate('components.avatar.blocks.batch.loop_one', '{{count}} loop', { count })
        : translate('components.avatar.blocks.batch.loop_other', '{{count}} loops', { count })
    case 'ask':
      return one
        ? translate('components.avatar.blocks.batch.agent_one', '{{count}} agent', { count })
        : translate('components.avatar.blocks.batch.agent_other', '{{count}} agents', { count })
    case 'other':
      return one
        ? translate('components.avatar.blocks.batch.other_one', '{{count}} other', { count })
        : translate('components.avatar.blocks.batch.other_other', '{{count}} others', { count })
  }
}

/** Where a batch's items came from, one count per kind of source: distinct workstreams, loops, watchers. */
export function batchSourcesLabel(items: readonly InboxItem[]): string {
  const sources = new Map<SourceGroup, Set<string>>()
  for (const item of items) {
    const group = sourceGroupOf(item.kind)
    const id =
      group === 'workstream' ? (item.source.workstreamId ?? item.source.id) : item.source.id
    const seen = sources.get(group) ?? new Set<string>()
    seen.add(`${item.hostId}:${id}`)
    sources.set(group, seen)
  }
  return [...sources].map(([group, ids]) => sourceGroupLabel(group, ids.size)).join(', ')
}

function BatchItem({
  item,
  index,
  onOpenDetail
}: {
  item: InboxItem
  index: number
  onOpenDetail: (detail: Detail) => void
}): React.JSX.Element {
  const host = useAvatarHostName(item.hostId)
  const controls = avatarItemControls(item)
  const origin = item.source.botOrigin
  const source = origin
    ? translate('components.avatar.bots.itemOrigin', '{{name}} · Item {{number}}', origin)
    : host === null
      ? item.source.id
      : `${item.source.id} · ${host}`
  return (
    <div
      data-testid="avatar-batch-item"
      data-item-kind={item.kind}
      className="flex flex-col gap-1.5"
    >
      <div className="flex items-start gap-2">
        <span className="min-w-0 flex-1 font-medium [overflow-wrap:anywhere]">
          {`${index + 1}. ${avatarItemTitle(item)}`}
        </span>
        <Button
          type="button"
          variant="link"
          size="xs"
          onClick={() =>
            onOpenDetail(
              controls.kind === 'decision'
                ? {
                    kind: 'decision',
                    workstreamId: controls.workstreamId,
                    decisionId: controls.decisionId
                  }
                : { kind: 'item', item }
            )
          }
        >
          {translate('components.avatar.blocks.details', 'Details')}
        </Button>
      </div>
      <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
        <span>{`${avatarItemKindLabel(item.kind)} · ${source}`}</span>
        {item.blocked ? (
          <span
            data-testid="avatar-blocks-work"
            className="font-medium text-status-warning-foreground"
          >
            {translate('components.avatar.blocks.batch.blocksWork', 'blocks work')}
          </span>
        ) : null}
        {item.floor !== null ? (
          <Badge variant="secondary" data-testid="avatar-floor-badge">
            {avatarFloorBadgeText(item.floor)}
          </Badge>
        ) : null}
      </div>
      {item.floor !== null ? (
        <blockquote
          data-testid="avatar-batch-original"
          className="line-clamp-4 border-l-2 border-border pl-3 text-sm whitespace-pre-wrap text-muted-foreground [overflow-wrap:anywhere]"
        >
          {item.originalText}
        </blockquote>
      ) : null}
      <AvatarItemAnswerControls item={item} />
    </div>
  )
}

/**
 * A batch the avatar passed to you, answerable in place: each item still open gets its own
 * controls, and items already answered fold into one count. Floor items carry their floor badge and
 * the requester's own words.
 */
export function AvatarBatchCard({
  itemIds,
  items
}: {
  itemIds: readonly string[]
  items: readonly InboxItem[]
}): React.JSX.Element {
  const [detail, setDetail] = useState<Detail | null>(null)
  const answered = Math.max(0, itemIds.length - items.length)
  if (items.length === 0) {
    return (
      <div
        role="status"
        data-chat-row="avatar-batch"
        data-batch-state="answered"
        className="flex min-w-0 items-center gap-2 text-xs text-chat-foreground-faint"
      >
        <Check aria-hidden="true" className="size-3.5 shrink-0 text-primary" />
        <span className="min-w-0 truncate">
          {translate('components.avatar.blocks.batch.allAnswered', 'All {{count}} answered', {
            count: itemIds.length
          })}
        </span>
      </div>
    )
  }
  return (
    <div data-chat-row="avatar-batch" className="flex min-w-0 flex-col gap-2">
      <section
        data-testid="avatar-batch"
        className="flex flex-col gap-3 rounded-lg border border-border bg-card px-3 py-2 text-sm"
      >
        <h3 className="flex flex-wrap items-center gap-x-2 font-semibold">
          <CircleHelp aria-hidden="true" className="size-4 shrink-0 text-primary" />
          {translate('components.avatar.blocks.batch.needYou', '{{count}} need you', {
            count: items.length
          })}
          <span className="font-normal text-muted-foreground">
            {translate('components.avatar.blocks.batch.from', 'from {{sources}}', {
              sources: batchSourcesLabel(items)
            })}
          </span>
        </h3>
        {items.map((item, index) => (
          <BatchItem key={item.id} item={item} index={index} onOpenDetail={setDetail} />
        ))}
        {answered > 0 ? (
          <p className="text-xs text-muted-foreground">
            {translate('components.avatar.blocks.batch.answered', '{{count}} already answered', {
              count: answered
            })}
          </p>
        ) : null}
      </section>
      {detail?.kind === 'decision' ? (
        <DecisionDetailSheet
          workstreamId={detail.workstreamId}
          decisionId={detail.decisionId}
          onClose={() => setDetail(null)}
        />
      ) : null}
      {detail?.kind === 'item' ? (
        <AvatarFloorItemSheet item={detail.item} onClose={() => setDetail(null)} />
      ) : null}
    </div>
  )
}
