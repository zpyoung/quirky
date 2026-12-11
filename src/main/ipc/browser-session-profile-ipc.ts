import { retainLocalGoogleCookieClearTarget } from '../browser/browser-google-cookie-clear-target'
import { registerGoogleCookieClearHandlers } from './browser-google-cookie-clear-ipc'
import { registerClientHostCookieImportHandlers } from './browser-client-host-cookie-import-ipc'
import { registerCookieClearHandlers } from './browser-cookie-clear-ipc'
import { BrowserWindow, ipcMain } from 'electron'
import { browserSessionRegistry } from '../browser/browser-session-registry'
import { getPairedRuntimeBrowserClientRouteIdentity } from '../browser/paired-runtime-browser-client-host-runtime'
import { isTrustedBrowserRenderer } from './browser-renderer-trust'
import { detectInstalledBrowsers, pickCookieFile } from '../browser/browser-cookie-import'
import {
  browserCookieImportSource,
  cookieFileImportSource
} from '../browser/browser-route-partition-cookie-import'
import {
  importCookieFileIntoSshRoutePartition,
  importCookiesIntoSshRoutePartition
} from '../browser/browser-ssh-route-cookie-import'
import type {
  BrowserCookieImportResult,
  BrowserSessionProfile,
  BrowserSessionProfileScope
} from '../../shared/browser-workspace-types'
import type { ManagedBrowserProfileOwner } from '../../shared/browser-profile-scope'
import { ensureManagedBrowserProfile } from '../browser/browser-managed-session-profiles'
import {
  getBrowserIdentityModeStatus,
  setBrowserIdentityMode
} from '../browser/browser-identity-mode-store'
import {
  listBrowserSitePermissions,
  setBrowserSitePermissionDecisions
} from '../browser/browser-site-permission-store'
import {
  isBrowserSitePermissionKey,
  isValidBrowserSitePermissionDecision,
  type BrowserSitePermissionEntry
} from '../../shared/browser-site-permission'
import { registerBrowserDataImportHandlers } from './browser-data-import-ipc'

export function registerBrowserSessionProfileHandlers(): void {
  ipcMain.removeHandler('browser:session:listProfiles')
  ipcMain.removeHandler('browser:session:createProfile')
  ipcMain.removeHandler('browser:session:deleteProfile')
  ipcMain.removeHandler('browser:session:ensureManagedProfile')
  ipcMain.removeHandler('browser:identity:get')
  ipcMain.removeHandler('browser:identity:set')
  ipcMain.removeHandler('browser:session:importCookies')
  ipcMain.removeHandler('browser:session:resolvePartition')
  ipcMain.removeHandler('browser:sitePermissions:list')
  ipcMain.removeHandler('browser:sitePermissions:set')

  ipcMain.handle('browser:session:listProfiles', (event): BrowserSessionProfile[] => {
    if (!isTrustedBrowserRenderer(event.sender)) {
      return []
    }
    return browserSessionRegistry.listProfiles()
  })

  ipcMain.handle(
    'browser:session:createProfile',
    async (
      event,
      args: { scope: BrowserSessionProfileScope; label: string }
    ): Promise<BrowserSessionProfile | null> => {
      if (!isTrustedBrowserRenderer(event.sender)) {
        return null
      }
      return await browserSessionRegistry.createProfile(args.scope, args.label)
    }
  )

  ipcMain.handle(
    'browser:session:ensureManagedProfile',
    (event, args: { owner: ManagedBrowserProfileOwner; label: string }) =>
      isTrustedBrowserRenderer(event.sender)
        ? ensureManagedBrowserProfile(args?.owner, args?.label)
        : null
  )

  ipcMain.handle('browser:identity:get', (event) => {
    if (!isTrustedBrowserRenderer(event.sender)) {
      return null
    }
    return getBrowserIdentityModeStatus()
  })

  ipcMain.handle('browser:identity:set', async (event, mode: unknown) => {
    if (!isTrustedBrowserRenderer(event.sender)) {
      return null
    }
    // Why reject rather than coerce: the RPC door validates against z.enum(['clean', 'native'])
    // and rejects. Coercing an unrecognized value to 'clean' made one concept answer an unknown
    // value two different ways, and reported success for a mode that was quietly replaced —
    // silently downgrading a future mode name the caller believed was honoured.
    if (mode !== 'clean' && mode !== 'native') {
      throw new Error(`Unsupported browser identity mode: ${String(mode)}`)
    }
    return setBrowserIdentityMode(mode)
  })

  ipcMain.handle(
    'browser:session:deleteProfile',
    async (event, args: { profileId: string }): Promise<boolean> => {
      if (!isTrustedBrowserRenderer(event.sender)) {
        return false
      }
      return browserSessionRegistry.deleteProfile(args.profileId)
    }
  )

  ipcMain.handle(
    'browser:session:importCookies',
    async (
      event,
      args: { profileId: string; sshTargetId?: unknown }
    ): Promise<BrowserCookieImportResult> => {
      if (!isTrustedBrowserRenderer(event.sender)) {
        return { ok: false, reason: 'Not authorized' }
      }
      const parent = BrowserWindow.fromWebContents(event.sender)
      const sshTargetId = sshRouteTargetId(args)
      if (sshTargetId) {
        return importCookieFileIntoSshRoutePartition(
          {
            sshTargetId,
            browserProfileId: args.profileId,
            targetRegistered: await isRegisteredSshTarget(sshTargetId)
          },
          () => pickCookieFile(parent)
        )
      }
      const profile = browserSessionRegistry.getProfile(args.profileId)
      if (!profile) {
        return { ok: false, reason: 'Session profile not found.' }
      }

      const source = await cookieFileImportSource(() => pickCookieFile(parent))
      if ('reason' in source) {
        return source
      }
      const result = await source.importInto(profile.partition)
      if (result.ok) {
        browserSessionRegistry.updateProfileSource(args.profileId, {
          ...source.badge,
          importedAt: Date.now()
        })
        return retainLocalGoogleCookieClearTarget(result, profile, args.profileId)
      }
      return result
    }
  )

  ipcMain.handle(
    'browser:session:resolvePartition',
    (event, args: { profileId: string | null }): string | null => {
      if (!isTrustedBrowserRenderer(event.sender)) {
        return null
      }
      return browserSessionRegistry.resolveKnownPartition(args.profileId)
    }
  )

  ipcMain.handle(
    'browser:sitePermissions:list',
    (event, args: { profileId: string }): BrowserSitePermissionEntry[] => {
      if (
        !isTrustedBrowserRenderer(event.sender) ||
        !browserSessionRegistry.getProfile(args.profileId)
      ) {
        return []
      }
      return listBrowserSitePermissions(args.profileId)
    }
  )

  ipcMain.handle(
    'browser:sitePermissions:set',
    (
      event,
      args: { profileId: string; origin: string; permission: unknown; decision: unknown }
    ): BrowserSitePermissionEntry[] => {
      if (
        !isTrustedBrowserRenderer(event.sender) ||
        !browserSessionRegistry.getProfile(args.profileId)
      ) {
        return []
      }
      if (
        !isBrowserSitePermissionKey(args.permission) ||
        (args.decision !== null &&
          !isValidBrowserSitePermissionDecision(args.permission, args.decision))
      ) {
        throw new Error('Unsupported site permission change')
      }
      setBrowserSitePermissionDecisions(
        args.profileId,
        args.origin,
        [args.permission],
        args.decision
      )
      return listBrowserSitePermissions(args.profileId)
    }
  )

  registerGoogleCookieClearHandlers()
  registerClientHostCookieImportHandlers()
  registerCookieClearHandlers()
  registerBrowserDataImportHandlers(importBrowserCookiesForProfile)

  ipcMain.removeHandler('browser:session:detectBrowsers')
  ipcMain.removeHandler('browser:session:detectBrowsersForClientHost')
  ipcMain.removeHandler('browser:session:importFromBrowser')

  ipcMain.handle(
    'browser:session:detectBrowsers',
    async (event): Promise<DetectedBrowserPickerEntry[]> => {
      if (!isTrustedBrowserRenderer(event.sender)) {
        return []
      }
      return detectedBrowserPickerEntries()
    }
  )

  // Why: the picker must list the machine the import will actually read from, and for a
  // client-hosted environment that is this desktop — never the (usually headless) remote.
  ipcMain.handle(
    'browser:session:detectBrowsersForClientHost',
    async (
      event,
      args: { environmentId: string }
    ): Promise<DetectedBrowserPickerEntry[] | null> => {
      if (!isTrustedBrowserRenderer(event.sender)) {
        return []
      }
      if (!getPairedRuntimeBrowserClientRouteIdentity(args.environmentId)) {
        return null
      }
      return detectedBrowserPickerEntries()
    }
  )

  ipcMain.handle(
    'browser:session:importFromBrowser',
    async (
      event,
      args: {
        profileId: string
        browserFamily: string
        browserProfile?: string
        sshTargetId?: unknown
      }
    ): Promise<BrowserCookieImportResult> => {
      if (!isTrustedBrowserRenderer(event.sender)) {
        return { ok: false, reason: 'Not authorized' }
      }
      return importBrowserCookiesForProfile(args)
    }
  )
}

async function importBrowserCookiesForProfile(args: {
  profileId: string
  browserFamily: string
  browserProfile?: string
  sshTargetId?: unknown
}): Promise<BrowserCookieImportResult> {
  const sshTargetId = sshRouteTargetId(args)
  if (sshTargetId) {
    return importCookiesIntoSshRoutePartition({
      sshTargetId,
      browserProfileId: args.profileId,
      targetRegistered: await isRegisteredSshTarget(sshTargetId),
      browserFamily: args.browserFamily,
      browserProfile: args.browserProfile
    })
  }
  const profile = browserSessionRegistry.getProfile(args.profileId)
  if (!profile) {
    return { ok: false, reason: 'Session profile not found.' }
  }
  const source = await browserCookieImportSource(args)
  if ('reason' in source) {
    return source
  }
  const result = await source.importInto(profile.partition)
  if (!result.ok) {
    return result
  }
  if (browserSessionRegistry.getProfile(args.profileId)?.partition !== profile.partition) {
    return { ok: false, reason: 'The session profile changed during import. Try again.' }
  }
  browserSessionRegistry.updateProfileSource(args.profileId, {
    ...source.badge,
    importedAt: Date.now()
  })
  return retainLocalGoogleCookieClearTarget(result, profile, args.profileId)
}

async function isRegisteredSshTarget(targetId: string): Promise<boolean> {
  const { getSshConnectionStore } = await import('./ssh/ssh')
  return getSshConnectionStore()?.getTarget(targetId) !== undefined
}

/** A page routed through an SSH host names its host, so the import lands in that host's jar. */
function sshRouteTargetId(args: { sshTargetId?: unknown }): string | null {
  return typeof args.sshTargetId === 'string' && args.sshTargetId.length > 0
    ? args.sshTargetId
    : null
}

type DetectedBrowserPickerEntry = {
  family: string
  label: string
  profiles: { name: string; directory: string }[]
  selectedProfile: string
}

// Why: the renderer only needs family/label/profiles for the UI picker. Strip cookiesPath,
// keychainService, and keychainAccount to avoid exposing filesystem paths and credential store
// identifiers to the renderer.
async function detectedBrowserPickerEntries(): Promise<DetectedBrowserPickerEntry[]> {
  return (await detectInstalledBrowsers()).map((browser) => ({
    family: browser.family,
    label: browser.label,
    profiles: browser.profiles,
    selectedProfile: browser.selectedProfile
  }))
}
