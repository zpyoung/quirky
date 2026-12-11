import type { Session } from 'electron'
import {
  BROWSER_SITE_PERMISSIONS,
  BROWSER_SITE_PERMISSION_LOCAL_FILES_ORIGIN,
  isBrowserSitePermissionKey,
  isValidBrowserSitePermissionDecision,
  type BrowserSitePermissionDecision,
  type BrowserSitePermissionEntry,
  type BrowserSitePermissionKey
} from '../../shared/browser-site-permission'
import { createBrowserProfileSiteStore } from './browser-profile-site-store'

export const BROWSER_SITE_PERMISSIONS_FILE_NAME = 'browser-site-permissions.json'

type SiteDecisions = BrowserSitePermissionEntry['decisions']

export type BrowserSitePermissionMemory = {
  get(
    origin: string,
    permission: BrowserSitePermissionKey
  ): BrowserSitePermissionDecision | undefined
  set(
    origin: string,
    permissions: readonly BrowserSitePermissionKey[],
    decision: BrowserSitePermissionDecision
  ): void
}

const permissionMemoryBySession = new WeakMap<Session, BrowserSitePermissionMemory>()

export function setBrowserPermissionMemory(
  session: Session,
  memory: BrowserSitePermissionMemory | null
): void {
  if (memory) {
    permissionMemoryBySession.set(session, memory)
  } else {
    permissionMemoryBySession.delete(session)
  }
}

export function browserPermissionMemory(session: Session): BrowserSitePermissionMemory | undefined {
  return permissionMemoryBySession.get(session)
}

function parseSiteDecisions(value: unknown): SiteDecisions | null {
  const decisions: SiteDecisions = {}
  if (value && typeof value === 'object') {
    for (const [permission, decision] of Object.entries(value)) {
      if (
        isBrowserSitePermissionKey(permission) &&
        isValidBrowserSitePermissionDecision(permission, decision)
      ) {
        decisions[permission] = decision
      }
    }
  }
  return Object.keys(decisions).length > 0 ? decisions : null
}

/** Browser profile id → origin → remembered answers. */
const store = createBrowserProfileSiteStore({
  fileName: BROWSER_SITE_PERMISSIONS_FILE_NAME,
  description: 'site permissions',
  parseEntry: parseSiteDecisions
})

/** Answers belong to the Quirky profile whose browser profiles they name. */
export function configureBrowserSitePermissionStore(profileDirectory: string): void {
  store.configure(profileDirectory)
}

export function getBrowserSitePermissionDecision(
  profileId: string,
  origin: string,
  permission: BrowserSitePermissionKey
): BrowserSitePermissionDecision | undefined {
  return store.get(profileId, origin)?.[permission]
}

/** Null forgets the answer, so the site is asked again. */
export function setBrowserSitePermissionDecisions(
  profileId: string,
  origin: string,
  permissions: readonly BrowserSitePermissionKey[],
  decision: BrowserSitePermissionDecision | null
): void {
  const current = store.get(profileId, origin)
  // Coalesced prompts settle once per waiting request; skip the durable write when nothing changes.
  if (permissions.every((permission) => (current?.[permission] ?? null) === decision)) {
    return
  }
  const decisions = { ...current }
  for (const permission of permissions) {
    if (decision) {
      decisions[permission] = decision
    } else {
      delete decisions[permission]
    }
  }
  store.set(profileId, origin, Object.keys(decisions).length > 0 ? decisions : null)
}

export function listBrowserSitePermissions(profileId: string): BrowserSitePermissionEntry[] {
  return store.list(profileId).flatMap(([origin, decisions]) => {
    if (origin !== BROWSER_SITE_PERMISSION_LOCAL_FILES_ORIGIN) {
      return [{ origin, decisions }]
    }
    const appDecisions = { ...decisions }
    for (const permission of BROWSER_SITE_PERMISSIONS) {
      delete appDecisions[permission]
    }
    return Object.keys(appDecisions).length > 0 ? [{ origin, decisions: appDecisions }] : []
  })
}

export function forgetBrowserSitePermissions(profileId: string): void {
  store.forget(profileId)
}
