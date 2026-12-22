import { useEffect, useState } from 'react'
import { chatViewKitShortfall } from '@/lib/plugin-chat-view-kit-check'
import type { PluginChatViewReason } from '@/lib/plugin-chat-view-reason'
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

export type PluginChatViewAgentRow = {
  agent: string
  value: ChatViewChoice
  /** The view that draws this agent unless the person chooses another. */
  defaultView: PluginChatViewListEntry | null
  /** The chosen view and why it isn't drawing, if it isn't. */
  problem: { entry: PluginChatViewListEntry; reason: PluginChatViewReason } | null
  isDefault: boolean
}

const isChoiceKey = (value: string): value is `${string}/${string}` => value.includes('/')

/** One row per chat agent: what draws it now and whether that works. */
export function pluginChatViewAgentRows(input: {
  agents: readonly string[]
  views: readonly PluginChatViewListEntry[]
  chosen: GlobalSettings['chatViewByAgent']
  shortfalls: ReadonlySet<string>
}): PluginChatViewAgentRow[] {
  const { agents, views, chosen, shortfalls } = input
  const all = new Set([...agents, ...views.flatMap((view) => view.defaultFor)])
  return [...all].map((agent) => {
    const defaultView = views.find((view) => view.defaultFor.includes(agent)) ?? null
    const stored = chosen?.[agent]
    const fallback =
      defaultView && isChoiceKey(defaultView.viewKey) ? defaultView.viewKey : 'builtin'
    const value = stored ?? fallback
    const entry = views.find((view) => view.viewKey === value)
    const reason =
      entry?.state === 'unavailable'
        ? entry.reason
        : entry && shortfalls.has(entry.viewKey)
          ? 'contract-unsupported'
          : null
    return {
      agent,
      value,
      defaultView,
      problem: entry && reason ? { entry, reason } : null,
      isDefault: stored === undefined
    }
  })
}
