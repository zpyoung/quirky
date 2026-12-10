import { useEffect } from 'react'
import { AppState } from 'react-native'
import { setBadgeCountAsync } from 'expo-notifications'

export function useUnreadWorkspaceBadge(count: number): void {
  useEffect(() => {
    const refresh = () => {
      // The system honors the user's existing Badges setting. This never asks for push access.
      void setBadgeCountAsync(count).catch(() => undefined)
    }
    refresh()
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        refresh()
      }
    })
    return () => subscription.remove()
  }, [count])
}
