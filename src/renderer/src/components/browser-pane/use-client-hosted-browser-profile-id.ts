import { useAppStore } from '@/store'

/** The server profile its latest page snapshot reports; null until then (Default). */
export function useClientHostedBrowserProfileId(browserPageId: string): string | null {
  return useAppStore(
    (s) => s.remoteBrowserPageHandlesByPageId[browserPageId]?.browserProfileId ?? null
  )
}
