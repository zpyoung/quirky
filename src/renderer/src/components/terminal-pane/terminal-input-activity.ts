import { makePaneKey } from '../../../../shared/stable-pane-id'
import { useAppStore } from '@/store'
import { noteTerminalWebglAtlasTyping } from '@/lib/pane-manager/terminal-webgl-atlas-rebuild-interaction'

export function recordTerminalUserInputForLeaf(tabId: string, leafId: string): void {
  noteTerminalWebglAtlasTyping()
  try {
    // Why: hibernation must see all user-authorized terminal writes, including
    // sends that bypass xterm.onData.
    useAppStore.getState().recordTerminalInput(makePaneKey(tabId, leafId))
  } catch {
    // Legacy/malformed layouts are ignored; hibernation remains conservative
    // when it cannot match live PTYs to stable pane keys.
  }
}
