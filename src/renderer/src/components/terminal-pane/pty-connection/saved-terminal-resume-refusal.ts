import { useAppStore } from '@/store'
import { recordLayoutApply } from '@/runtime/layout-apply-send'
import { QUIRKY_LAYOUT_OWNER_IS_MAIN } from '../../../../../shared/layout-owner-switch'
import type { SavedTerminalResumeRefusal } from '../../../../../shared/agent-session-resume'
import { parsePaneKey } from '../../../../../shared/stable-pane-id'
import type { ColdRestoreAgentResumeStartup } from './fresh-spawn-types'

export function retireRefusedSavedTerminalResume(
  startup: ColdRestoreAgentResumeStartup | null | undefined,
  refusal: SavedTerminalResumeRefusal
): void {
  const captured = startup?.sleepingRecordEntry
  if (refusal !== 'conflict' || startup?.useLiveEntry || !captured) {
    return
  }
  const state = useAppStore.getState()
  if (!QUIRKY_LAYOUT_OWNER_IS_MAIN) {
    if (state.sleepingAgentSessionsByPaneKey[captured.paneKey] === captured.record) {
      state.clearSleepingAgentSession(captured.paneKey)
    }
    return
  }
  const pane = parsePaneKey(captured.paneKey)
  if (pane && captured.record.paneKey === captured.paneKey) {
    recordLayoutApply(state, captured.record.worktreeId, {
      type: 'retireSleepingResume',
      tabId: pane.tabId,
      expected: captured.record
    })
  }
}
