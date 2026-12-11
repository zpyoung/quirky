import { useAppStore } from '@/store'
import { QUIRKY_LAYOUT_OWNER_IS_MAIN } from '../../../../../shared/layout-owner-switch'
import type { SavedTerminalResumeRefusal } from '../../../../../shared/agent-session-resume'
import type { ColdRestoreAgentResumeStartup } from './fresh-spawn-types'

export function retireRefusedSavedTerminalResume(
  startup: ColdRestoreAgentResumeStartup | null | undefined,
  refusal: SavedTerminalResumeRefusal
): void {
  const captured = startup?.sleepingRecordEntry
  // Main would need a compare-and-clear against the captured record, not an unconditional wake.
  if (
    refusal === 'conflict' &&
    !QUIRKY_LAYOUT_OWNER_IS_MAIN &&
    !startup?.useLiveEntry &&
    captured
  ) {
    const state = useAppStore.getState()
    if (state.sleepingAgentSessionsByPaneKey[captured.paneKey] === captured.record) {
      state.clearSleepingAgentSession(captured.paneKey)
    }
  }
}
