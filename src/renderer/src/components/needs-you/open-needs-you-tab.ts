import { useAppStore } from '@/store'

/** Opens the right sidebar on the Needs you tab, from any view. */
export function openNeedsYouTab(): void {
  const store = useAppStore.getState()
  store.setRightSidebarTab('needs-you')
  store.setRightSidebarOpen(true)
}

/** The titlebar count's click: shows the panel, or hides the sidebar when the panel is already showing. */
export function toggleNeedsYouTab(): void {
  const { rightSidebarOpen, rightSidebarTab, setRightSidebarOpen } = useAppStore.getState()
  if (rightSidebarOpen && rightSidebarTab === 'needs-you') {
    setRightSidebarOpen(false)
    return
  }
  openNeedsYouTab()
}
