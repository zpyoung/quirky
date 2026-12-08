import { useEffect } from 'react'
import { useAppStore } from '@/store'
import { selectNeedsYouView, type NeedsYouView } from '@/store/slices/needs-you/needs-you-view'
import { retainNeedsYouSync } from './needs-you-sync'

/** The Needs you list across every host this window has contact with. */
export function useNeedsYouView(): NeedsYouView {
  return useAppStore(selectNeedsYouView)
}

/** Keeps every host's list streaming into the store while the caller is mounted. */
export function useNeedsYouSync(): void {
  useEffect(() => retainNeedsYouSync(), [])
}

/** The number the titlebar and the activity rail show. */
export function useNeedsYouCount(): number {
  return useAppStore((state) => selectNeedsYouView(state).count)
}
