import type { InboxItem } from '../../../src/shared/avatar/avatar-types'
import type {
  NeedsYouItem,
  NeedsYouResolution
} from '../../../src/shared/needs-you/needs-you-types'
import { needsYouOriginNames } from '../../../src/shared/needs-you/needs-you-origin'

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

/** The item's known place, agent and project, or the request kind when no names are available. */
export function originParts(item: Pick<InboxItem, 'kind' | 'origin'>): string[] {
  const { place, agent, project } = needsYouOriginNames(item)
  return [place, agent, project].filter((part): part is string => part !== null)
}

const SURFACE_PHRASES = {
  desktop: 'on your desktop',
  phone: 'on a phone',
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

/** Set only while an answer waits for its plugin; `unconfirmed` is normal and says nothing. */
export function pickupNote(item: Pick<NeedsYouItem, 'answerDelivery' | 'origin'>): string | null {
  if (item.answerDelivery !== 'pending') {
    return null
  }
  const plugin = item.origin?.workspaceLabel?.trim() || 'the plugin'
  return `Waiting for ${plugin} to pick it up.`
}

/** For the answer this phone just sent; an ended row may be quoting someone else's. */
export function deliveryNote(
  item: Pick<NeedsYouItem, 'answerDelivery' | 'resolution' | 'origin'>
): string | null {
  const waiting = pickupNote(item)
  if (waiting === null) {
    return null
  }
  const label = item.resolution?.answerLabel
  return `${label ? `Sent “${label}”.` : 'Sent.'} ${waiting}`
}
