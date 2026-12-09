import { useCallback } from 'react'

// RNW's announceForAccessibility is a no-op; returning false routes announcements to the polite live region.
export function useAccessibilityAnnouncer(): (message: string) => Promise<boolean> {
  return useCallback(async (_message: string) => false, [])
}
