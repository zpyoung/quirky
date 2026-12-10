import { normalizeBrowserNavigationUrl } from '../../../../shared/browser-url'
import { QUIRKY_BROWSER_BLANK_URL } from '../../../../shared/constants'
import { createWebRuntimeSessionBrowserTab } from '@/runtime/web-runtime-browser-creation'
import { useAppStore } from '@/store'
import { moveBrowserPageAcrossDevices } from './browser-page-device-move'

/**
 * Last committed URL, reduced to what is safe to restore on another browser engine.
 * A blank or non-web destination reopens blank rather than replaying something the
 * new page cannot reproduce; Quirky never reconstructs a request body.
 */
export function resolveBrowserReopenOnServerUrl(
  url: string | null | undefined
): string | undefined {
  if (typeof url !== 'string') {
    return undefined
  }
  let normalized: string | null = null
  try {
    normalized = normalizeBrowserNavigationUrl(url)
  } catch {
    return undefined
  }
  if (!normalized || normalized === QUIRKY_BROWSER_BLANK_URL || normalized.startsWith('file:')) {
    return undefined
  }
  return normalized
}

/** Reopens the address; retires the original only when its ownership and address still match. */
export async function reopenBrowserPageOnServer(args: {
  environmentId: string
  worktreeId: string
  lastCommittedUrl: string | null | undefined
  browserPageId?: string
}): Promise<boolean> {
  const url = resolveBrowserReopenOnServerUrl(args.lastCommittedUrl)
  if (
    url &&
    args.browserPageId &&
    useAppStore.getState().remoteBrowserPageHandlesByPageId[args.browserPageId]
  ) {
    const outcome = await moveBrowserPageAcrossDevices({
      browserPageId: args.browserPageId,
      worktreeId: args.worktreeId,
      environmentId: args.environmentId,
      destination: 'server'
    })
    return outcome !== 'failed'
  }
  return createWebRuntimeSessionBrowserTab({
    worktreeId: args.worktreeId,
    environmentId: args.environmentId,
    url,
    // Omitting client placement is what `browser.tabCreate` reads as server placement.
    placementPreference: 'server',
    focusOnCreate: true
  })
}
