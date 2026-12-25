import {
  AUTO_LAYOUT_VIEWPORT_MARGIN,
  fitExpandedCards,
  type AutoFitUnit
} from '../../../src/shared/sidebar-list/auto-card-fit'
import type { AgentActivityDisplayMode } from '../../../src/shared/ui-chrome-types'
import type { WorktreeCardDetails } from '../../../src/shared/worktree/card-properties'
import { buildAgentRowLineageTree } from './agent-row-lineage'
import { phoneNeedsYouReasons } from './phone-needs-you'
import { getWorktreeDotStatus } from './workspace-list-ordering'
import type { Section, Worktree } from './workspace-list-types'
import { getWorktreeRowIdentity } from './worktree-host-row-identity'

/** A card title's line at the default text size; the list measures the real one. */
export const DEFAULT_TITLE_LINE_HEIGHT = 17

// Sizes from WorktreeListRow, its agent rows and the section header, until a card is measured.
const ROW_PADDING = 20
const ROW_SEPARATOR = 1
const SECTION_HEADER_PADDING = 16
const SECTION_ICON_HEIGHT = 14
const SMALL_TEXT_SCALE = 11 / 14
const AGENT_SUMMARY_MIN_HEIGHT = 24
const AGENT_ROW_GAP = 3

export type MeasuredCardHeights = {
  compact: ReadonlyMap<string, number>
  expanded: ReadonlyMap<string, number>
  /** Each section's header with the workspaces being created under it. */
  headers: ReadonlyMap<string, number>
}

type PhoneCardFitInput = {
  sections: readonly Section[]
  /** What an expanded card shows. */
  details: WorktreeCardDetails
  agentActivityDisplayMode: AgentActivityDisplayMode
  titleLineHeight: number
  measured: MeasuredCardHeights
  /** The list's height without the room kept under its last row. */
  viewportHeight: number
}

function fitTier(row: Worktree): AutoFitUnit['tier'] {
  if (row.isActive) {
    return 0
  }
  if (phoneNeedsYouReasons(row).length > 0) {
    return 1
  }
  return getWorktreeDotStatus(row) === 'working' ? 2 : 3
}

function estimateAgentsHeight(
  row: Worktree,
  mode: AgentActivityDisplayMode,
  smallLine: number
): number {
  const agents = row.agents ?? []
  if (agents.length === 0) {
    return 0
  }
  const roots = buildAgentRowLineageTree(agents).rootRows.length
  if (mode !== 'full' && roots > 1) {
    return AGENT_ROW_GAP + Math.max(AGENT_SUMMARY_MIN_HEIGHT, smallLine)
  }
  return AGENT_ROW_GAP + Math.max(1, roots) * (AGENT_ROW_GAP + smallLine)
}

function cardHeights(
  row: Worktree,
  key: string,
  input: PhoneCardFitInput
): Pick<AutoFitUnit, 'compactHeight' | 'expandedHeight'> {
  const { details, measured, titleLineHeight } = input
  const smallLine = titleLineHeight * SMALL_TEXT_SCALE
  const growth =
    (details.metaRow ? 2 + smallLine : 0) +
    (details.inlineAgents
      ? estimateAgentsHeight(row, input.agentActivityDisplayMode, smallLine)
      : 0)
  const expanded = measured.expanded.get(key)
  const compact =
    measured.compact.get(key) ??
    (expanded === undefined
      ? ROW_PADDING +
        titleLineHeight +
        (row.needsYouReasons?.length ? 4 + smallLine : 0) +
        (row.lineageChildCount ? 12 + smallLine : 0)
      : expanded - growth)
  return { compactHeight: compact, expandedHeight: expanded ?? compact + growth }
}

function headerHeight(section: Section, input: PhoneCardFitInput): number {
  const creations = section.pendingCreations?.length ?? 0
  // Nothing is drawn, so a height measured earlier is stale.
  if (!section.title && creations === 0) {
    return 0
  }
  const { measured, titleLineHeight } = input
  const smallLine = titleLineHeight * SMALL_TEXT_SCALE
  const title = section.title
    ? SECTION_HEADER_PADDING + Math.max(SECTION_ICON_HEIGHT, smallLine)
    : 0
  const creating = ROW_PADDING + titleLineHeight + 2 + smallLine
  return measured.headers.get(section.key) ?? title + creations * creating
}

/** The cards the phone's Auto layout expands, by the desktop's priority rules. */
export function fitPhoneCards(input: PhoneCardFitInput): Set<string> {
  const { sections } = input
  const units = sections.flatMap((section) =>
    section.data.map((row): AutoFitUnit => {
      const key = getWorktreeRowIdentity(row)
      return { key, tier: fitTier(row), ...cardHeights(row, key, input) }
    })
  )
  const fixedHeight = sections.reduce(
    (sum, section) =>
      sum + headerHeight(section, input) + Math.max(0, section.data.length - 1) * ROW_SEPARATOR,
    0
  )
  return fitExpandedCards({
    units,
    fixedHeight,
    viewportHeight: input.viewportHeight,
    margin: AUTO_LAYOUT_VIEWPORT_MARGIN
  })
}
