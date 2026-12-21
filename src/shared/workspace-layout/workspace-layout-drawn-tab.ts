// A simulator (mobile emulator) or plugin panel tab a window drew: main records it under the
// window's ids. What it shows is the window's; the layout holds only the tab.

import { applied, refuse, type Applied } from './workspace-layout-command-steps'
import type { CommandOf, LayoutContext } from './workspace-layout-command-types'
import { drawnTabOpen, withSendersGroup } from './workspace-layout-content-commands'
import type { WorkspaceLayoutModel } from './workspace-layout-model'
import { placeContentTab } from './workspace-layout-tab-commands'

/** The same open again changes nothing; an id another tab holds, or a group main lacks, refuses. */
export function openDrawnTab(
  model: WorkspaceLayoutModel,
  command: CommandOf<'openSimulatorTab' | 'openPluginTab'>,
  context: LayoutContext
): Applied {
  const key = command.workspace
  const shown =
    command.type === 'openPluginTab'
      ? { kind: 'plugin' as const, entityId: command.panelKey }
      : { kind: 'simulator' as const, entityId: command.tabId }
  const drawn = drawnTabOpen(
    model,
    key,
    command.tabId,
    (tab) => tab.kind === shown.kind && tab.entityId === shown.entityId,
    true
  )
  if (drawn) {
    return drawn
  }
  const workspace = model.workspaces[key]
  if (
    command.groupId &&
    workspace?.groups.length &&
    !workspace.groups.some((entry) => entry.id === command.groupId)
  ) {
    // Another group would put the tab where the window did not.
    return refuse('group_not_found')
  }
  const tab = {
    id: command.tabId,
    ...shown,
    createdAt: command.createdAt ?? context.now(),
    customTitle: null,
    color: null
  }
  const target = withSendersGroup(model, key, command.groupId)
  return applied(placeContentTab(target, key, tab, command, context).model, { tabId: tab.id })
}
