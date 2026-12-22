import type { PluginHostListEntry } from '../../../../preload/api-types'
import { PluginAgentApprovalDialog } from './PluginAgentApprovalDialog'
import { PluginViewApprovalDialog } from './PluginViewApprovalDialog'
import type { PluginApprovalsState } from './plugin-approval-state'

/** The dialog for the approval under review. Allowing one moves on to the plugin's next. */
export function PluginApprovalDialogs({
  approvals,
  plugins
}: {
  approvals: PluginApprovalsState
  plugins: readonly PluginHostListEntry[]
}): React.JSX.Element | null {
  const { review, context, reload, openWaiting, close } = approvals
  if (!review) {
    return null
  }
  const { row, opened } = review
  const dialog = {
    row,
    reload,
    onClose: close,
    onApproved: () => {
      close()
      openWaiting(row.pluginKey)
    },
    plugin: plugins.find((plugin) => plugin.pluginKey === row.pluginKey)
  }
  return row.subject.kind === 'agent' ? (
    <PluginAgentApprovalDialog key={opened} {...dialog} />
  ) : (
    <PluginViewApprovalDialog
      key={opened}
      {...dialog}
      agents={context.rows.filter(
        (entry) => entry.pluginKey === row.pluginKey && entry.subject.kind === 'agent'
      )}
    />
  )
}
