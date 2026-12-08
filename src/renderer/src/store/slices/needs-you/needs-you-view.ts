import { countNeedsYou, type NeedsYouItem } from '../../../../../shared/needs-you/needs-you-types'
import type { AppState } from '../../types'
import type { AskCardModel } from '../fork-ask-question-tool/asks'
import type { NeedsYouHostRef, NeedsYouHostState } from './needs-you-host-state'

/** One row of the list: an item, the host it came from, and for an older host's ask, the ask itself. */
export type NeedsYouEntry = {
  /** Unique across hosts; item ids are only unique within a host. */
  key: string
  host: NeedsYouHostRef
  item: NeedsYouItem
  /** Set for asks read from a host without a ledger; they answer through `ask.answer` there. */
  legacyAsk: AskCardModel | null
}

export type NeedsYouHostBanner =
  | { kind: 'no-contact'; host: NeedsYouHostRef; lastContactAt: number | null }
  | { kind: 'older-version'; host: NeedsYouHostRef; version: string | null }

/** Everything the panel, the titlebar and the avatar pane draw, derived once per store change. */
export type NeedsYouView = {
  /** Blocking items with you, oldest first. */
  waiting: readonly NeedsYouEntry[]
  /** Blocking items the avatar is looking at: shown, never counted. */
  held: readonly NeedsYouEntry[]
  /** Updates, newest first. */
  updates: readonly NeedsYouEntry[]
  banners: readonly NeedsYouHostBanner[]
  count: number
  /** Whether any host is known, which is when the tab and the titlebar count have something to say. */
  hasHosts: boolean
}

const EMPTY_VIEW: NeedsYouView = {
  waiting: [],
  held: [],
  updates: [],
  banners: [],
  count: 0,
  hasHosts: false
}

function entriesOf(host: NeedsYouHostState): NeedsYouEntry[] {
  if (host.mode === 'no-contact') {
    return []
  }
  return host.items.map((item) => ({
    key: `${host.hostKey}:${item.id}`,
    host,
    item,
    legacyAsk: host.mode === 'older-version' ? (host.asksById.get(item.source.id) ?? null) : null
  }))
}

function bannersOf(hosts: readonly NeedsYouHostState[]): NeedsYouHostBanner[] {
  return hosts.flatMap((host): NeedsYouHostBanner[] => {
    if (host.mode === 'no-contact') {
      return [{ kind: 'no-contact', host, lastContactAt: host.lastContactAt }]
    }
    return host.mode === 'older-version'
      ? [{ kind: 'older-version', host, version: host.version }]
      : []
  })
}

export function buildNeedsYouView(hosts: readonly NeedsYouHostState[]): NeedsYouView {
  if (hosts.length === 0) {
    return EMPTY_VIEW
  }
  const entries = hosts.flatMap(entriesOf)
  const blocking = entries.filter((entry) => entry.item.group === 'blocking')
  return {
    waiting: blocking
      .filter((entry) => entry.item.counted)
      .sort((a, b) => a.item.waitStartAt - b.item.waitStartAt),
    held: blocking
      .filter((entry) => !entry.item.counted)
      .sort((a, b) => a.item.waitStartAt - b.item.waitStartAt),
    updates: entries
      .filter((entry) => entry.item.group === 'update')
      .sort((a, b) => b.item.waitStartAt - a.item.waitStartAt),
    banners: bannersOf(hosts),
    count: countNeedsYou(entries.map((entry) => entry.item)),
    hasHosts: true
  }
}

let cached: { hosts: AppState['needsYouHosts']; view: NeedsYouView } | null = null

/** The list across every host with contact; memoized on the hosts record so selectors can call it freely. */
export function selectNeedsYouView(state: Pick<AppState, 'needsYouHosts'>): NeedsYouView {
  const hosts = state.needsYouHosts
  if (cached?.hosts !== hosts) {
    cached = { hosts, view: buildNeedsYouView(Object.values(hosts)) }
  }
  return cached.view
}
