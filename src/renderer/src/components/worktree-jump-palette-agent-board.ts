import { useAppStore } from '@/store'

/** The agents board covers the main area, so whatever the palette opens there must come in front of it. */
export function closeAgentBoardOverPaletteTarget(): void {
  if (useAppStore.getState().agentDashboardDrawerOpen) {
    useAppStore.getState().setAgentDashboardDrawerOpen(false)
  }
}
