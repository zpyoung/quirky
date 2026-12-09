import React from 'react'

import { WorktreeCardSurface } from './worktree-card-surface'
import type { WorktreeCardProps } from './worktree-card-model'
import { useWorktreeCardController } from './use-worktree-card-controller'
import { useNeedsYouReasonBadges } from './workspace-attention/use-needs-you-reason-badges'

export { shouldBeginWorktreeRename } from './worktree-card-model'
export type { ActiveSurfaceVariant } from './worktree-card-model'

type ForkWorktreeCardProps = WorktreeCardProps & { inProjectGroupLooseSection?: boolean }

const WorktreeCard = React.memo(function WorktreeCard({
  worktree,
  repo,
  isActive,
  isActiveSurface = isActive,
  activeSurfaceVariant = 'primary',
  isMultiSelected = false,
  revealHighlight = false,
  revealHighlightTone = 'default',
  selectedWorktrees,
  onActivate,
  onWorktreeCardClick,
  onImmediateActivate,
  onSelectionGesture,
  onContextMenuSelect,
  onAssignWorkspaceStatus,
  onCardDragStart,
  onCardDragEnd,
  nativeDragEnabled = true,
  hideRepoBadge,
  hostContextLabel,
  showProjectName,
  inPinnedSection = false,
  inProjectGroupLooseSection = false,
  activationRowKey,
  renameRowKey,
  contentIndent = 0,
  flushSurface = false,
  lineageChildCount = 0,
  lineageChildWorktreeIds,
  lineageCollapsed = false,
  lineageChildren,
  lineageChildrenStyle,
  onLineageToggle,
  isLineageDropTarget = false,
  affiliateListMode = false,
  statusPrDisplay = null,
  reasonBadges: reasonBadgesProp
}: ForkWorktreeCardProps): React.JSX.Element {
  const needsYouReasonBadges = useNeedsYouReasonBadges(worktree)
  const reasonBadges = reasonBadgesProp !== undefined ? reasonBadgesProp : needsYouReasonBadges
  const card = useWorktreeCardController({
    worktree,
    repo,
    isActive,
    isActiveSurface,
    activeSurfaceVariant,
    isMultiSelected,
    revealHighlight,
    revealHighlightTone,
    selectedWorktrees,
    onActivate,
    onWorktreeCardClick,
    onImmediateActivate,
    onSelectionGesture,
    onContextMenuSelect,
    onAssignWorkspaceStatus,
    onCardDragStart,
    onCardDragEnd,
    nativeDragEnabled,
    hideRepoBadge,
    hostContextLabel,
    showProjectName,
    inPinnedSection: inPinnedSection || inProjectGroupLooseSection,
    activationRowKey,
    renameRowKey,
    contentIndent,
    flushSurface,
    lineageChildCount,
    lineageChildWorktreeIds,
    lineageCollapsed,
    lineageChildren,
    lineageChildrenStyle,
    onLineageToggle,
    isLineageDropTarget,
    affiliateListMode,
    statusPrDisplay,
    reasonBadges
  })

  return <WorktreeCardSurface card={card} />
})

export default WorktreeCard
