import React, { useState } from 'react'
import { Activity, Clock, Plug, Tag } from 'lucide-react'
import { translate } from '@/i18n/i18n'
import { formatUiRelativeTime } from '@/i18n/relative-time-format'
import { getWorktreeStatusLabel } from '@/lib/worktree-status'
import type { Worktree } from '../../../../shared/worktree/types'
import {
  WorktreeCardDetailSection,
  WorktreeCardDetailSectionContent
} from './WorktreeCardDetailSection'
import { DetailHeader } from './WorktreeCardMetadataControls'
import { TagChip } from './worktree-tags/TagChip'
import { useTagChipValues } from './worktree-tags/WorktreeCardTagChips'
import { useWorktreeActivityStatus } from './use-worktree-activity-status'

type HoverFactsWorktree = Pick<Worktree, 'id' | 'tags' | 'portBlock' | 'lastActivityAt'>

/** What the hover details add to a card: tags, agent state in words, last activity, port block. */
export function hasWorktreeHoverFacts(
  worktree: Pick<Worktree, 'tags' | 'portBlock'>,
  showTags: boolean
): boolean {
  return (showTags && (worktree.tags?.length ?? 0) > 0) || Boolean(worktree.portBlock)
}

export function WorktreeCardHoverFacts({
  worktree,
  showTags
}: {
  worktree: HoverFactsWorktree
  showTags: boolean
}): React.JSX.Element {
  const status = useWorktreeActivityStatus(worktree.id)
  const [openedAt] = useState(() => Date.now())
  const portBlock = worktree.portBlock
  const tagNames = worktree.tags ?? []
  return (
    <>
      {showTags && tagNames.length > 0 ? (
        <WorktreeCardDetailSection>
          <DetailHeader
            icon={<Tag className="size-3 text-muted-foreground" />}
            label={translate('auto.components.sidebar.WorktreeCardHoverFacts.tags', 'Tags')}
          />
          <WorktreeCardDetailSectionContent>
            <HoverTagList names={tagNames} />
          </WorktreeCardDetailSectionContent>
        </WorktreeCardDetailSection>
      ) : null}
      <WorktreeCardDetailSection>
        <DetailHeader
          icon={<Activity className="size-3 text-muted-foreground" />}
          label={translate('auto.components.sidebar.WorktreeCardHoverFacts.state', 'State')}
        />
        <WorktreeCardDetailSectionContent className="space-y-0.5 text-[12px] text-foreground">
          <div>{getWorktreeStatusLabel(status)}</div>
          {worktree.lastActivityAt > 0 ? (
            <div className="flex items-center gap-1 text-muted-foreground">
              <Clock className="size-3" aria-hidden />
              {translate(
                'auto.components.sidebar.WorktreeCardHoverFacts.lastActivity',
                'Last activity {{when}}',
                { when: formatUiRelativeTime(worktree.lastActivityAt - openedAt) }
              )}
            </div>
          ) : null}
        </WorktreeCardDetailSectionContent>
      </WorktreeCardDetailSection>
      {portBlock ? (
        <WorktreeCardDetailSection>
          <DetailHeader
            icon={<Plug className="size-3 text-muted-foreground" />}
            label={translate(
              'auto.components.sidebar.WorktreeCardHoverFacts.portBlock',
              'Port block'
            )}
          />
          <WorktreeCardDetailSectionContent className="text-[12px] tabular-nums text-foreground">
            {translate(
              'auto.components.sidebar.WorktreeCardHoverFacts.portRange',
              'Ports {{start}}–{{end}} (PORT={{start}})',
              { start: portBlock.start, end: portBlock.start + portBlock.size - 1 }
            )}
          </WorktreeCardDetailSectionContent>
        </WorktreeCardDetailSection>
      ) : null}
    </>
  )
}

function HoverTagList({ names }: { names: readonly string[] }): React.JSX.Element {
  const chips = useTagChipValues(names)
  return (
    <div className="flex flex-wrap gap-1">
      {chips.map((tag) => (
        <TagChip key={tag.name} tag={tag} />
      ))}
    </div>
  )
}
