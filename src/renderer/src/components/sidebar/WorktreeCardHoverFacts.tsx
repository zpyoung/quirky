import React, { useState } from 'react'
import { Activity, Clock, FolderGit2, Plug, Server, Tag } from 'lucide-react'
import { translate } from '@/i18n/i18n'
import { formatUiRelativeTime } from '@/i18n/relative-time-format'
import { formatAgentToolPreview } from '@/lib/agent-row-tool-preview'
import { getWorktreeStatusLabel } from '@/lib/worktree-status'
import type { Worktree } from '../../../../shared/worktree/types'
import {
  WorktreeCardDetailSection,
  WorktreeCardDetailSectionContent
} from './WorktreeCardDetailSection'
import { DetailHeader } from './WorktreeCardMetadataControls'
import { inheritedSourceLabel } from './worktree-tags/inherited-source-label'
import { useInheritedTagIndex } from './worktree-tags/use-inherited-tag-index'
import { TagChip } from './worktree-tags/TagChip'
import { useTagChipValues } from './worktree-tags/WorktreeCardTagChips'
import { useWorktreeActivityStatus } from './use-worktree-activity-status'
import { useWorktreeAgentRows } from './useWorktreeAgentRows'

type HoverFactsWorktree = Pick<
  Worktree,
  'id' | 'repoId' | 'hostId' | 'projectGroupId' | 'tags' | 'portBlock' | 'lastActivityAt'
>

/** What the hover details add to a card: project, host, tags, agent state in words, last activity, port block. */
export function hasWorktreeHoverFacts(
  worktree: Pick<Worktree, 'tags' | 'portBlock'>,
  showTags: boolean,
  projectLabel?: string,
  hostLabel?: string
): boolean {
  return (
    (showTags && (worktree.tags?.length ?? 0) > 0) ||
    Boolean(worktree.portBlock) ||
    Boolean(projectLabel) ||
    Boolean(hostLabel)
  )
}

export function WorktreeCardHoverFacts({
  worktree,
  showTags,
  projectLabel,
  hostLabel
}: {
  worktree: HoverFactsWorktree
  showTags: boolean
  projectLabel?: string
  hostLabel?: string
}): React.JSX.Element {
  const status = useWorktreeActivityStatus(worktree.id)
  const agentRows = useWorktreeAgentRows(worktree.id)
  const permissionReason =
    status === 'permission'
      ? agentRows
          .filter((row) => row.state === 'waiting')
          .map((row) => formatAgentToolPreview(row.entry, row.state))
          .find((preview) => preview.length > 0)
      : undefined
  const [openedAt] = useState(() => Date.now())
  const portBlock = worktree.portBlock
  const tagNames = worktree.tags ?? []
  const inheritedTags = useInheritedTagIndex().inheritedByWorktree(worktree)
  return (
    <>
      {projectLabel || hostLabel ? (
        <WorktreeCardDetailSection>
          <DetailHeader
            icon={<FolderGit2 className="size-3 text-muted-foreground" />}
            label={translate('auto.components.sidebar.WorktreeCardHoverFacts.project', 'Project')}
          />
          <WorktreeCardDetailSectionContent className="space-y-0.5 text-[12px] text-foreground">
            {projectLabel ? <div className="break-words">{projectLabel}</div> : null}
            {hostLabel ? (
              <div className="flex items-center gap-1 text-muted-foreground">
                <Server className="size-3 shrink-0" aria-hidden />
                <span className="break-words">
                  {translate(
                    'auto.components.sidebar.WorktreeCardHoverFacts.host',
                    'Host {{host}}',
                    {
                      host: hostLabel
                    }
                  )}
                </span>
              </div>
            ) : null}
          </WorktreeCardDetailSectionContent>
        </WorktreeCardDetailSection>
      ) : null}
      {showTags && tagNames.length + inheritedTags.length > 0 ? (
        <WorktreeCardDetailSection>
          <DetailHeader
            icon={<Tag className="size-3 text-muted-foreground" />}
            label={translate('auto.components.sidebar.WorktreeCardHoverFacts.tags', 'Tags')}
          />
          <WorktreeCardDetailSectionContent className="space-y-1">
            {tagNames.length > 0 ? <HoverTagList names={tagNames} /> : null}
            {inheritedTags.map(({ name, source }) => (
              <div key={name} className="flex min-w-0 items-center gap-1.5 text-[11px]">
                <HoverTagList names={[name]} />
                <span className="min-w-0 truncate text-muted-foreground">
                  {inheritedSourceLabel([source])}
                </span>
              </div>
            ))}
          </WorktreeCardDetailSectionContent>
        </WorktreeCardDetailSection>
      ) : null}
      <WorktreeCardDetailSection>
        <DetailHeader
          icon={<Activity className="size-3 text-muted-foreground" />}
          label={translate('auto.components.sidebar.WorktreeCardHoverFacts.state', 'State')}
        />
        <WorktreeCardDetailSectionContent className="space-y-0.5 text-[12px] text-foreground">
          <div>
            {permissionReason
              ? translate(
                  'auto.components.sidebar.WorktreeCardHoverFacts.statusWithReason',
                  '{{status}}: {{reason}}',
                  { status: getWorktreeStatusLabel(status), reason: permissionReason }
                )
              : getWorktreeStatusLabel(status)}
          </div>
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
