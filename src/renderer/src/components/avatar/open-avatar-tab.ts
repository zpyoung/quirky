import { useAppStore } from '@/store'

/** Opens the right sidebar on the avatar's tab, from any view. */
export function openAvatarTab(): void {
  const store = useAppStore.getState()
  store.setRightSidebarTab('avatar')
  store.setRightSidebarOpen(true)
}

/** Opens the full-page Rules view. */
export function openAvatarRules(): void {
  useAppStore.getState().setActiveView('avatar-rules')
}
