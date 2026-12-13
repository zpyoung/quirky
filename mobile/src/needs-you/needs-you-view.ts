import { countNeedsYou, type NeedsYouItem } from '../../../src/shared/needs-you/needs-you-types'
import type { NeedsYouHostFeedState } from './needs-you-host-feed'
import { agoLabel } from './needs-you-item-text'
import type { OlderHostAsk } from './older-host-asks'

/** What the view builder reads about one paired host. */
export type NeedsYouHostInput = {
  hostId: string
  /** The name this phone shows for the host. */
  name: string
  /** Epoch ms of the last successful connection this phone remembers, for a host it has not reached this session. */
  lastConnectedAt: number | null
  feed: NeedsYouHostFeedState
  /** The host's pending asks; read only for a host without the ledger. */
  olderAsks: readonly OlderHostAsk[]
}

export type NeedsYouItemRow = {
  kind: 'item'
  key: string
  hostId: string
  hostLabel: string
  item: NeedsYouItem
  /** The item just ended; the row says who answered and goes away on its own. */
  ended: boolean
}

export type NeedsYouOlderAskRow = {
  kind: 'older-ask'
  key: string
  hostId: string
  hostLabel: string
  ask: OlderHostAsk
}

export type NeedsYouRow = NeedsYouItemRow | NeedsYouOlderAskRow

export type NeedsYouHostBanner = {
  hostId: string
  tone: 'no-contact' | 'older-version'
  message: string
}

export type NeedsYouView = {
  /** Counted blocking items and older hosts' asks, oldest first. */
  waiting: readonly NeedsYouRow[]
  /** Counted issue-workflow approvals, oldest first; they count in `count` but not in `waiting`. */
  workflowApprovals: readonly NeedsYouItemRow[]
  /** Blocking items the avatar is looking at; shown, never counted. */
  held: readonly NeedsYouItemRow[]
  /** Updates, newest first. */
  updates: readonly NeedsYouItemRow[]
  banners: readonly NeedsYouHostBanner[]
  /** The tab badge: blocking items with you across every host in contact. */
  count: number
  /** More than one host is paired, so rows name the host they came from. */
  multiHost: boolean
  /** Hosts still being read for the first time, so an empty list is not yet "nothing waiting". */
  loading: boolean
}

export const EMPTY_NEEDS_YOU_VIEW: NeedsYouView = {
  waiting: [],
  workflowApprovals: [],
  held: [],
  updates: [],
  banners: [],
  count: 0,
  multiHost: false,
  loading: true
}

const ISSUE_WORKFLOW_SOURCE_KIND = 'issue-workflow'

const PENDING_CONNECTIONS = new Set(['connecting', 'handshaking'])

function noContactMessage(input: NeedsYouHostInput, now: number): string {
  const lastContact = input.feed.lastContactAt ?? input.lastConnectedAt
  const ago = lastContact === null ? '' : ` Last contact ${agoLabel(lastContact, now)}.`
  return `No contact with ${input.name}.${ago} Work on it may still be running.`
}

function olderVersionMessage(input: NeedsYouHostInput): string {
  const { appVersion } = input.feed
  const runs = appVersion === null ? 'runs an older Quirky' : `runs Quirky ${appVersion}`
  return `${input.name} ${runs}. Only its pending asks show here.`
}

function waitStartOf(row: NeedsYouRow): number {
  const start = row.kind === 'item' ? row.item.waitStartAt : row.ask.waitStartAt
  return start ?? Number.MAX_SAFE_INTEGER
}

/**
 * One list across every paired host. A host this phone cannot reach shows a banner and no items,
 * and adds nothing to the count; a host without the ledger shows its pending asks under a banner
 * naming its version, and those asks count.
 */
export function buildNeedsYouView(inputs: readonly NeedsYouHostInput[], now: number): NeedsYouView {
  const waiting: NeedsYouRow[] = []
  const workflowApprovals: NeedsYouItemRow[] = []
  const held: NeedsYouItemRow[] = []
  const updates: NeedsYouItemRow[] = []
  const banners: NeedsYouHostBanner[] = []
  const countedItems: NeedsYouItem[] = []
  let olderAskCount = 0
  let loading = false

  for (const input of inputs) {
    const { feed } = input
    if (feed.connection !== 'connected') {
      if (PENDING_CONNECTIONS.has(feed.connection)) {
        loading = true
      } else {
        banners.push({
          hostId: input.hostId,
          tone: 'no-contact',
          message: noContactMessage(input, now)
        })
      }
      continue
    }
    if (feed.support === 'probing') {
      loading = true
      continue
    }
    if (feed.support === 'older') {
      banners.push({
        hostId: input.hostId,
        tone: 'older-version',
        message: olderVersionMessage(input)
      })
      for (const ask of input.olderAsks) {
        waiting.push({
          kind: 'older-ask',
          key: `${input.hostId}:ask:${ask.askId}`,
          hostId: input.hostId,
          hostLabel: input.name,
          ask
        })
        olderAskCount += 1
      }
      continue
    }
    loading ||= !feed.loaded
    const row = (item: NeedsYouItem, ended: boolean): NeedsYouItemRow => ({
      kind: 'item',
      key: `${input.hostId}:${item.id}`,
      hostId: input.hostId,
      hostLabel: input.name,
      item:
        item.kind === 'chat-prompt' && (!feed.chatPrompts || !item.source.chatPrompt)
          ? { ...item, answerShape: 'none' }
          : item,
      ended
    })
    for (const item of feed.items) {
      if (item.group === 'update') {
        updates.push(row(item, false))
      } else if (item.counted) {
        if (item.source.kind === ISSUE_WORKFLOW_SOURCE_KIND) {
          workflowApprovals.push(row(item, false))
        } else {
          waiting.push(row(item, false))
        }
        countedItems.push(item)
      } else {
        held.push(row(item, false))
      }
    }
    for (const item of feed.settling) {
      waiting.push(row(item, true))
    }
  }

  waiting.sort((a, b) => waitStartOf(a) - waitStartOf(b))
  workflowApprovals.sort((a, b) => a.item.waitStartAt - b.item.waitStartAt)
  held.sort((a, b) => a.item.waitStartAt - b.item.waitStartAt)
  updates.sort((a, b) => b.item.updatedAt - a.item.updatedAt)
  return {
    waiting,
    workflowApprovals,
    held,
    updates,
    banners,
    count: countNeedsYou(countedItems) + olderAskCount,
    multiHost: inputs.length > 1,
    loading
  }
}
