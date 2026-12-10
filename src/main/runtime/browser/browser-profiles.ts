import { clearGoogleCookiesForRuntimeProfile } from '../../browser/browser-google-cookie-clear'
import { clearCookiesForRuntimeProfile } from '../../browser/browser-profile-cookie-clear'
import { createBrowserTabInRenderer } from './browser-tab-renderer-create'
import type {
  BrowserDetectProfilesResult,
  BrowserProfileCreateResult,
  BrowserProfileDeleteResult,
  BrowserProfileListResult,
  BrowserTabProfileCloneResult,
  BrowserTabProfileShowResult,
  BrowserTabSetProfileResult,
  BrowserProfileClearDefaultCookiesResult,
  BrowserProfileImportFromBrowserResult
} from '../../../shared/runtime-types'
import { BrowserError } from '../../browser/browser-error'
import type { BrowserSessionProfile } from '../../../shared/browser-workspace-types'
import { browserSessionRegistry } from '../../browser/browser-session-registry'
import { browserExtensionProfileForId } from '../../browser/extensions/browser-extension-sessions'
import type {
  BrowserExtensionListResult,
  BrowserExtensionReloadResult
} from '../../../shared/browser-extensions'
import { browserManager } from '../../browser/browser-manager'
import { randomUUID } from 'node:crypto'
import { ipcMain } from 'electron'
import { waitForTabRegistration } from '../../ipc/browser-tab-registration-wait'
import {
  detectInstalledBrowsers,
  importCookiesFromBrowser,
  selectBrowserProfile
} from '../../browser/browser-cookie-import'
import type {
  BrowserCommandTargetParams,
  RuntimeBrowserCommandHost
} from './browser-command-contracts'
import type { RuntimeBrowserCommandTargets } from './browser-command-targets'
import type { RuntimeBrowserTabCatalog } from './browser-tab-catalog'
import type { RuntimeBrowserClientPlacement } from '../../../shared/runtime-browser-placement'

function requireBrowserProfile(profileId: string): BrowserSessionProfile {
  // Why: 'default' is a synthetic id; fall back to the registry's default profile when not registered.
  const profile =
    browserSessionRegistry.getProfile(profileId) ??
    (profileId === 'default' ? browserSessionRegistry.getDefaultProfile() : null)
  if (!profile) {
    throw new BrowserError('invalid_argument', `Browser profile ${profileId} was not found`)
  }
  return profile
}

export class RuntimeBrowserProfiles {
  constructor(
    private readonly host: Pick<
      RuntimeBrowserCommandHost,
      | 'getRuntimeId'
      | 'getAuthoritativeWindow'
      | 'getRuntimeBrowserPageRegistry'
      | 'getBrowserHostLeaseRegistry'
      | 'notifyHeadlessBrowserSessionTabsChanged'
    >,
    private readonly targets: Pick<
      RuntimeBrowserCommandTargets,
      'requireAgentBrowserBridge' | 'resolveBrowserCommandTarget'
    >,
    private readonly catalog: Pick<
      RuntimeBrowserTabCatalog,
      'describeBrowserTab' | 'resolveClientHostedBrowserPage'
    >
  ) {}

  async browserTabSetProfile(
    params: {
      profileId: string
    } & BrowserCommandTargetParams
  ): Promise<BrowserTabSetProfileResult> {
    const profile = requireBrowserProfile(params.profileId)

    // Why first: the server-local target path cannot resolve folder workspaces or remote guests.
    const clientPage = await this.catalog.resolveClientHostedBrowserPage(params)
    if (clientPage) {
      const { browserPageId } = clientPage
      if (clientPage.browserProfileId === profile.id) {
        return { browserPageId, profileId: profile.id, profileLabel: profile.label }
      }
      const authority = this.host.getBrowserHostLeaseRegistry()
      const publish = (placement: RuntimeBrowserClientPlacement): void => {
        this.host
          .getRuntimeBrowserPageRegistry()
          .replaceClientPagePlacement(
            browserPageId,
            clientPage.placement,
            placement,
            undefined,
            profile.id
          )
        this.host.notifyHeadlessBrowserSessionTabsChanged?.(clientPage.workspaceId)
      }
      // Deleted while the target resolved: the client would rebuild the page in a retired profile.
      requireBrowserProfile(profile.id)
      const placement = await authority.switchClientPageProfile(
        {
          authorityRuntimeId: authority.authorityRuntimeId,
          authorityEpoch: authority.authorityEpoch,
          browserPageId,
          browserHostClientId: clientPage.placement.browserHostClientId,
          browserHostGeneration: clientPage.placement.browserHostGeneration,
          pageHostGeneration: clientPage.placement.pageHostGeneration
        },
        { id: profile.id, label: profile.label, scope: profile.scope },
        // Why: a switch that finished after the caller's timeout still moved the page.
        publish
      )
      publish(placement)
      return { browserPageId, profileId: profile.id, profileLabel: profile.label }
    }

    const target = await this.targets.resolveBrowserCommandTarget(params)
    const browserPageId =
      target.browserPageId ??
      this.targets.requireAgentBrowserBridge().getActivePageId(target.worktreeId)
    if (!browserPageId) {
      throw new BrowserError('browser_no_tab', 'No browser tab open in this worktree')
    }

    // Why: short-circuit no-op switches so the renderer doesn't needlessly tear down and remount the webview.
    const currentProfileId = browserManager.getSessionProfileIdForTab(browserPageId) ?? 'default'
    if (currentProfileId === profile.id) {
      return {
        browserPageId,
        profileId: profile.id,
        profileLabel: profile.label
      }
    }

    // Deleted while the target resolved: the renderer would remount the page in a retired partition.
    requireBrowserProfile(profile.id)
    const win = this.host.getAuthoritativeWindow()
    const requestId = randomUUID()
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        ipcMain.removeListener('browser:tabSetProfileReply', handler)
        reject(new Error('Tab profile update timed out'))
      }, 10_000)

      const handler = (
        _event: Electron.IpcMainEvent,
        reply: { requestId: string; error?: string }
      ): void => {
        if (reply.requestId !== requestId) {
          return
        }
        clearTimeout(timer)
        ipcMain.removeListener('browser:tabSetProfileReply', handler)
        if (reply.error) {
          reject(new Error(reply.error))
        } else {
          resolve()
        }
      }
      ipcMain.on('browser:tabSetProfileReply', handler)
      win.webContents.send('browser:requestTabSetProfile', {
        requestId,
        browserPageId,
        profileId: profile.id,
        sessionPartition: profile.partition
      })
    })

    // Why: profile change remounts the webview; wait for re-register so follow-up commands see the new profile and an attached guest.
    try {
      await waitForTabRegistration(browserPageId)
    } catch {
      // Best-effort: re-register won't fire while the worktree is hidden; downstream commands retry once the pane re-mounts.
    }

    return {
      browserPageId,
      profileId: profile.id,
      profileLabel: profile.label
    }
  }

  async browserTabProfileShow(params: {
    page: string
    worktree?: string
  }): Promise<BrowserTabProfileShowResult> {
    const target = await this.targets.resolveBrowserCommandTarget(params)
    const tab = this.catalog.describeBrowserTab(params.page, target.worktreeId)
    return {
      browserPageId: tab.browserPageId,
      worktreeId: tab.worktreeId ?? null,
      profileId: tab.profileId ?? null,
      profileLabel: tab.profileLabel ?? null
    }
  }

  async browserTabProfileClone(
    params: {
      profileId: string
    } & BrowserCommandTargetParams
  ): Promise<BrowserTabProfileCloneResult> {
    const target = await this.targets.resolveBrowserCommandTarget(params)
    const sourceBrowserPageId =
      target.browserPageId ??
      this.targets.requireAgentBrowserBridge().getActivePageId(target.worktreeId)
    if (!sourceBrowserPageId) {
      throw new BrowserError('browser_no_tab', 'No browser tab open in this worktree')
    }
    const sourceTab = this.catalog.describeBrowserTab(sourceBrowserPageId, target.worktreeId)
    const profile = browserSessionRegistry.getProfile(params.profileId)
    if (!profile) {
      throw new BrowserError(
        'invalid_argument',
        `Browser profile ${params.profileId} was not found`
      )
    }
    // Deleted while the source resolved: the copy would mount in a retired partition.
    if (!browserSessionRegistry.getProfile(profile.id)) {
      throw new BrowserError('invalid_argument', `Browser profile ${profile.id} was not found`)
    }
    const created = await createBrowserTabInRenderer(
      this.host,
      sourceTab.url,
      sourceTab.worktreeId ?? target.worktreeId,
      profile.id,
      profile.partition
    )
    // Why: wait for the cloned tab's webview to register so the returned browserPageId is operable by the next CLI call.
    try {
      await waitForTabRegistration(created.browserPageId)
    } catch {
      // Best-effort: registration may not fire if the worktree is hidden.
    }
    return {
      browserPageId: created.browserPageId,
      sourceBrowserPageId,
      profileId: profile.id,
      profileLabel: profile.label
    }
  }

  async browserProfileList(): Promise<BrowserProfileListResult> {
    return {
      profiles: browserSessionRegistry.listProfiles(),
      executorRuntimeId: this.host.getRuntimeId()
    }
  }

  async browserExtensionList({
    profileId = 'default'
  }: {
    profileId?: string
  }): Promise<BrowserExtensionListResult> {
    const profile = browserExtensionProfileForId(requireBrowserProfile(profileId).id)
    if (!profile) {
      throw new BrowserError('invalid_argument', 'Browser profile is no longer available')
    }
    return { profileId, extensions: await profile.list() }
  }

  async browserExtensionReload({
    extensionId,
    profileId
  }: {
    extensionId: string
    profileId?: string
  }): Promise<BrowserExtensionReloadResult> {
    const profiles = profileId
      ? [requireBrowserProfile(profileId)]
      : browserSessionRegistry.listProfiles()
    let installed = false
    let reloaded = 0
    let failed = 0
    for (const { id } of profiles) {
      const result = await browserExtensionProfileForId(id)?.reload(extensionId)
      if (result) {
        installed ||= result.installed
        reloaded += result.reloaded
        failed += result.failed
      }
    }
    if (!installed) {
      throw new BrowserError('invalid_argument', 'Browser extension is not installed')
    }
    return { extensionId, reloaded, failed }
  }

  async browserProfileCreate(params: {
    label: string
    scope: 'isolated' | 'imported'
  }): Promise<BrowserProfileCreateResult> {
    return {
      profile: await browserSessionRegistry.createProfile(params.scope, params.label)
    }
  }

  async browserProfileDelete(params: { profileId: string }): Promise<BrowserProfileDeleteResult> {
    return {
      deleted: await browserSessionRegistry.deleteProfile(params.profileId),
      profileId: params.profileId
    }
  }

  async browserProfileDetectBrowsers(): Promise<BrowserDetectProfilesResult> {
    return {
      // Why: expose only display metadata; filesystem paths and keychain identifiers stay on the runtime server.
      browsers: (await detectInstalledBrowsers()).map((browser) => ({
        family: browser.family,
        label: browser.label,
        profiles: browser.profiles,
        selectedProfile: browser.selectedProfile
      }))
    }
  }

  async browserProfileImportFromBrowser(params: {
    profileId: string
    browserFamily: string
    browserProfile?: string
    supportsPartitionSkippedCookies?: true
  }): Promise<BrowserProfileImportFromBrowserResult> {
    const profile = browserSessionRegistry.getProfile(params.profileId)
    if (!profile) {
      return { ok: false, reason: 'Session profile not found.' }
    }
    if (
      params.browserProfile &&
      (/[/\\]/.test(params.browserProfile) || params.browserProfile.includes('..'))
    ) {
      return { ok: false, reason: 'Invalid browser profile name.' }
    }

    const browsers = await detectInstalledBrowsers()
    let browser = browsers.find((candidate) => candidate.family === params.browserFamily)
    if (!browser) {
      return { ok: false, reason: 'Browser not found on this system.' }
    }

    if (params.browserProfile && params.browserProfile !== browser.selectedProfile) {
      const reselected = await selectBrowserProfile(browser, params.browserProfile)
      if (!reselected) {
        return {
          ok: false,
          reason: `No cookies database found for profile "${params.browserProfile}".`
        }
      }
      browser = reselected
    }

    const result = await importCookiesFromBrowser(browser, profile.partition, {
      canReportPartitionSkippedCookies: params.supportsPartitionSkippedCookies === true
    })
    if (!result.ok) {
      return result
    }

    const profileName =
      browser.profiles.find((candidate) => candidate.directory === browser.selectedProfile)?.name ??
      browser.selectedProfile
    browserSessionRegistry.updateProfileSource(params.profileId, {
      browserFamily: browser.family,
      profileName,
      importedAt: Date.now()
    })
    return { ...result, profileId: params.profileId, executorRuntimeId: this.host.getRuntimeId() }
  }

  async browserProfileClearGoogleCookies(params: { profileId: string; executorRuntimeId: string }) {
    return clearGoogleCookiesForRuntimeProfile(params, this.host.getRuntimeId())
  }

  async browserProfileClearDefaultCookies(): Promise<BrowserProfileClearDefaultCookiesResult> {
    return { cleared: await browserSessionRegistry.clearProfileSessionCookies('default') }
  }

  async browserProfileClearCookies(params: { profileId: string; executorRuntimeId: string }) {
    return clearCookiesForRuntimeProfile(params, this.host.getRuntimeId())
  }
}
