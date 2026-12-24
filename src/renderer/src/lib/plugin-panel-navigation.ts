import type { WorkspaceKey } from '../../../shared/folder-workspace-types'
import type { PanelSelection } from './plugin-command-selection'

/** Slot id a panel gets for one of its plugin's owner approvals; manifest slot ids can't hold a colon. */
export const PLUGIN_APPROVAL_SLOT = 'quirky:approval'

export type PanelSlotTarget = {
  slotId: string
  projectKey?: string
  groupId?: string
  workspaceKey?: WorkspaceKey
  resourceId?: string
}
type Navigation =
  | string
  | PanelSlotTarget
  | { command: string; selection?: PanelSelection; presentation?: 'dialog' }
type Destination = { tabId: string; generation: string }
type Receiver = { generation: string; send: (command: Navigation) => void }
const frames = new Map<string, Receiver>()
let pending: (Destination & { command: Navigation; expires: number }) | undefined

// Only the most recent navigation can be waiting for a newly opened tab.
export function navigatePluginPanel(destination: Destination, command: Navigation): void {
  pending = undefined
  const frame = frames.get(destination.tabId)
  if (frame?.generation === destination.generation) {
    frame.send(command)
    return
  }
  pending = { ...destination, command, expires: Date.now() + 15000 }
}

export function attachPanelNavigation(
  { tabId, generation }: Destination,
  send: (command: Navigation) => void
) {
  const frame = { generation, send }
  frames.set(tabId, frame)
  if (pending?.tabId === tabId && pending.generation === generation) {
    const { command, expires } = pending
    pending = undefined
    if (Date.now() < expires) {
      send(command)
    }
  }
  return () => {
    if (frames.get(tabId) === frame) {
      frames.delete(tabId)
    }
  }
}
