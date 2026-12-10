import { createContext, useContext } from 'react'
import { useAppStore } from '@/store'
import type { ActiveRightSidebarTab } from '../../../../shared/ui-chrome-types'

export const DockPanelVisibility = createContext<boolean | null>(null)

export function useSidebarPanelVisible(tab: ActiveRightSidebarTab): boolean {
  const dockVisible = useContext(DockPanelVisibility)
  const sidebarVisible = useAppStore(
    (state) => dockVisible === null && state.rightSidebarOpen && state.rightSidebarTab === tab
  )
  return dockVisible ?? sidebarVisible
}
