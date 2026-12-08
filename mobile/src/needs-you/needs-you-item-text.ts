import type { InboxItem } from '../../../src/shared/avatar/avatar-types'
import type { NeedsYouResolution } from '../../../src/shared/needs-you/needs-you-types'
import { getWorktreeLabel } from '../session/worktree-label'

const MINUTE_MS = 60_000
const HOUR_MS = 60 * MINUTE_MS
const DAY_MS = 24 * HOUR_MS

/** The compact wait column: `now`, `14m`, `3h`, `2d`. */
export function waitLabel(startAt: number, now: number): string {
  const elapsed = Math.max(0, now - startAt)
  if (elapsed < MINUTE_MS) {
    return 'now'
  }
  if (elapsed < HOUR_MS) {
    return `${Math.floor(elapsed / MINUTE_MS)}m`
  }
  return elapsed < DAY_MS ? `${Math.floor(elapsed / HOUR_MS)}h` : `${Math.floor(elapsed / DAY_MS)}d`
}

/** A past moment in words for a banner: `just now`, `12m ago`, `2h ago`. */
export function agoLabel(at: number, now: number): string {
  const elapsed = waitLabel(at, now)
  return elapsed === 'now' ? 'just now' : `${elapsed} ago`
}

function firstLine(text: string): string {
  return (
    text
      .split('\n')
      .find((line) => line.trim().length > 0)
      ?.trim() ?? text.trim()
  )
}

/** The row's one-line headline: the item's title, else the first line of its words. */
export function itemTitle(item: Pick<InboxItem, 'title' | 'summary' | 'originalText'>): string {
  return item.title ?? firstLine(item.summary ?? item.originalText)
}

/** Where the item came from, outermost first: workspace, workstream or loop, then the agent. */
export function originParts(item: Pick<InboxItem, 'origin' | 'source'>): string[] {
  const { origin, source } = item
  const workspace =
    origin?.workspaceLabel ??
    (source.worktreeId ? getWorktreeLabel(undefined, source.worktreeId) : null)
  const parts = [
    workspace,
    origin?.workstreamLabel ?? origin?.loopLabel ?? source.workstreamId ?? null,
    origin?.agentLabel ?? null
  ]
  return parts.filter((part): part is string => part !== null && part !== '')
}

const SURFACE_PHRASES = {
  desktop: 'on your desktop',
  phone: 'on this phone',
  terminal: 'in the terminal',
  chat: 'in the chat'
} as const

/** Who ended an item and what they did, for a row answered while you were looking at it. */
export function resolutionSummary(resolution: NeedsYouResolution | null | undefined): string {
  if (!resolution) {
    return 'This was already settled.'
  }
  const answer = resolution.answerLabel ? `: ${resolution.answerLabel}` : ''
  switch (resolution.by) {
    case 'you': {
      const place = resolution.surface ? ` ${SURFACE_PHRASES[resolution.surface]}` : ''
      return resolution.reason === 'withdrawn' ? `Cancelled${place}` : `Answered${place}${answer}`
    }
    case 'avatar':
      return `The avatar answered${answer}`
    case 'rule':
      return `Settled by one of your rules${answer}`
    case 'source':
      return resolution.reason === 'timed-out' ? 'It timed out' : 'Its source withdrew it'
  }
}
