import { pluginAgentId } from '../../shared/plugins/plugin-agent-id'
import type { PluginChatViewContribution } from '../../shared/plugins/plugin-agent-manifest'
import {
  pluginViewOffSchema,
  type ApprovedPluginView,
  type PluginApprovalRow
} from '../../shared/plugins/plugin-approval'
import type {
  PluginChatViewListEntry,
  PluginChatViewUnavailableReason
} from '../../shared/plugins/plugin-chat-view'
import {
  isInvalidDiscoveredPlugin,
  type DiscoveredPlugin,
  type ValidDiscoveredPlugin
} from './plugin-discovery'

export type PluginChatViewListInput = {
  discovered: readonly DiscoveredPlugin[]
  rows: readonly PluginApprovalRow[]
  approvedView(viewKey: string): ApprovedPluginView | null
  /** `settings.pluginViewsOff`. */
  off: Readonly<Record<string, unknown>>
}

type ViewStanding =
  | { state: 'ready'; kitMajor: number; view: ApprovedPluginView }
  | { state: 'unavailable'; reason: PluginChatViewUnavailableReason }

const unavailable = (reason: PluginChatViewUnavailableReason): ViewStanding => ({
  state: 'unavailable',
  reason
})

/** Where one view stands. `stale` marks an off entry left by code that has since changed. */
function viewStanding(
  input: PluginChatViewListInput,
  plugin: ValidDiscoveredPlugin,
  view: PluginChatViewContribution,
  viewKey: string
): { standing: ViewStanding; stale: boolean } {
  const row = input.rows.find(
    (entry) =>
      entry.pluginKey === plugin.pluginKey &&
      entry.subject.kind === 'view' &&
      entry.subject.id === view.id
  )
  if (!row) {
    return { standing: unavailable('plugin-off'), stale: false }
  }
  if (row.problem && row.problem !== 'program-missing') {
    return { standing: unavailable(row.problem), stale: false }
  }
  const off = pluginViewOffSchema.safeParse(input.off[viewKey])
  const stale = off.success && off.data.fingerprint !== row.fingerprint
  if (off.success && !stale) {
    return { standing: unavailable(off.data.reason), stale }
  }
  const approved = input.approvedView(viewKey)
  const kitMajor = plugin.manifest.requires?.chatView
  if (approved && kitMajor !== undefined) {
    return { standing: { state: 'ready', kitMajor, view: approved }, stale }
  }
  // An approval that base consent doesn't cover yet still waits for a decision.
  const reason = row.state === 'approved' ? 'pending' : row.state
  return { standing: unavailable(reason), stale }
}

/** Every chat view this computer's plugins declare, and the off entries that no longer apply. */
export function listPluginChatViews(input: PluginChatViewListInput): {
  views: PluginChatViewListEntry[]
  staleOff: string[]
} {
  const views: PluginChatViewListEntry[] = []
  const staleOff: string[] = []
  for (const plugin of input.discovered) {
    if (isInvalidDiscoveredPlugin(plugin)) {
      continue
    }
    for (const view of plugin.manifest.contributes.chatViews ?? []) {
      const viewKey = `${plugin.grantKey ?? plugin.pluginKey}/${view.id}`
      const { standing, stale } = viewStanding(input, plugin, view, viewKey)
      if (stale) {
        staleOff.push(viewKey)
      }
      views.push({
        viewKey,
        pluginKey: plugin.pluginKey,
        pluginName: plugin.manifest.name,
        viewId: view.id,
        title: view.title,
        defaultFor: view.defaultFor.map((id) => pluginAgentId(plugin.pluginKey, id)),
        ...standing
      })
    }
  }
  return { views, staleOff }
}
