import { useEffect, useState } from 'react'
import {
  missingPluginChatViewReason,
  type PluginChatViewListing
} from '@/lib/plugin-chat-view-directory'
import { chatViewKitShortfall } from '@/lib/plugin-chat-view-kit-check'
import { pluginChatViewOwnerName } from '@/lib/plugin-chat-view-name-memory'
import type { PluginChatViewReason } from '@/lib/plugin-chat-view-reason'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host'
import type { GlobalSettings } from '../../../../shared/global-settings-types'
import type { ChatViewChoice } from '../../../../shared/plugins/plugin-approval'
import type { PluginChatViewListEntry } from '../../../../shared/plugins/plugin-chat-view'

/** Approved views this window can't run, which only the window itself can tell. */
export function usePluginChatViewShortfalls(
  views: readonly PluginChatViewListEntry[]
): ReadonlySet<string> {
  const [short, setShort] = useState<ReadonlySet<string>>(() => new Set<string>())
  useEffect(() => {
    let cancelled = false
    const check = async (): Promise<void> => {
      const found = new Set<string>()
      for (const entry of views) {
        if (
          entry.state === 'ready' &&
          (await chatViewKitShortfall(entry.kitMajor, entry.view.requires)) !== null
        ) {
          found.add(entry.viewKey)
        }
      }
      if (!cancelled) {
        setShort(found)
      }
    }
    void check()
    return () => {
      cancelled = true
    }
  }, [views])
  return short
}

export type PluginChatViewPairedHost = {
  hostId: string
  name: string
  agents: readonly string[]
}

export type PluginChatViewAgentRow = {
  agent: string
  /** The host whose name for the agent the row shows; absent when no host lists it. */
  hostId: string | undefined
  /** The paired computers that have an agent this one doesn't. */
  computers: readonly string[]
  value: ChatViewChoice
  /** The view that draws this agent unless the person chooses another. */
  defaultView: PluginChatViewListEntry | null
  /** The wanted view and why it isn't drawing, if it isn't. */
  problem: {
    entry: PluginChatViewListEntry | null
    pluginName: string | null
    reason: PluginChatViewReason
  } | null
  isDefault: boolean
}

const isChoiceKey = (value: string): value is `${string}/${string}` => value.includes('/')

/** One row per chat agent any host has or a choice names: what draws it and whether that works. */
export function pluginChatViewAgentRows(input: {
  agents: readonly string[]
  pairedHosts: readonly PluginChatViewPairedHost[]
  views: readonly PluginChatViewListEntry[]
  listing: PluginChatViewListing
  chosen: GlobalSettings['chatViewByAgent']
  shortfalls: ReadonlySet<string>
}): PluginChatViewAgentRow[] {
  const { agents, pairedHosts, views, listing, chosen, shortfalls } = input
  const all = new Set([
    ...agents,
    ...pairedHosts.flatMap((host) => host.agents),
    ...views.flatMap((view) => view.defaultFor),
    ...Object.keys(chosen ?? {})
  ])
  return [...all].map((agent) => {
    const paired = agents.includes(agent)
      ? []
      : pairedHosts.filter((host) => host.agents.includes(agent))
    const defaultView = views.find((view) => view.defaultFor.includes(agent)) ?? null
    const stored = chosen?.[agent]
    const fallback =
      defaultView && isChoiceKey(defaultView.viewKey) ? defaultView.viewKey : 'builtin'
    const value = stored ?? fallback
    const entry = views.find((view) => view.viewKey === value) ?? null
    let reason: PluginChatViewReason | null = null
    if (entry?.state === 'unavailable') {
      reason = entry.reason
    } else if (entry && shortfalls.has(entry.viewKey)) {
      reason = 'contract-unsupported'
    } else if (!entry && value !== 'builtin') {
      reason = missingPluginChatViewReason(listing)
    }
    return {
      agent,
      hostId: agents.includes(agent) ? LOCAL_EXECUTION_HOST_ID : paired[0]?.hostId,
      computers: paired.map((host) => host.name),
      value,
      defaultView,
      problem: reason
        ? {
            entry,
            pluginName: entry?.pluginName ?? pluginChatViewOwnerName(value, views),
            reason
          }
        : null,
      isDefault: stored === undefined
    }
  })
}
