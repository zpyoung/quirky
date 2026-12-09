import { useEffect, useLayoutEffect, useState } from 'react'
import { toast } from 'sonner'
import { emitBrowserCookieImportToast } from '@/lib/browser-cookie-import-toast'
import { useAppStore } from '@/store'
import { useMountedRef } from '@/hooks/useMountedRef'
import { shouldShowBrowserImportHint } from './browser-import-hint-visibility'
import type {
  BrowserSessionProfile,
  BrowserViewportPresetId
} from '../../../../../shared/browser-workspace-types'
import type {
  BrowserPageSiteDisplay,
  BrowserSiteColorScheme
} from '../../../../../shared/browser-site-display'
import type { BrowserPageZoomDirection } from '../../../../../shared/browser-page-zoom'
import {
  addBrowserPageSiteDisplayListener,
  publishBrowserPageSiteDisplay
} from '../host-guest/browser-page-zoom'
import {
  BrowserToolbarMenuDropdown,
  type BrowserToolbarPageActions
} from './browser-toolbar-menu-dropdown'
import { useBrowserPageCookieImport } from './use-browser-page-cookie-import'
import { BrowserToolbarProfileDialogs } from './browser-toolbar-profile-dialogs'
import { switchClientHostedBrowserPageProfile } from '../client-hosted-browser-profile-switch'
import { errorMessage } from '../../../../../shared/error-message'
import { BROWSER_CLIENT_PROFILE_SWITCH_RUNTIME_CAPABILITY } from '../../../../../shared/browser-runtime-capabilities'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '../../../../../shared/execution-host'
import { translate } from '@/i18n/i18n'
import type { BrowserChromeOverflowMenuProps } from './browser-chrome-toolbar'
import { applyBrowserViewportPreset } from './browser-viewport-preset-apply'

const NO_PROFILES: BrowserSessionProfile[] = []

type BrowserToolbarMenuProps = {
  currentProfileId: string | null
  workspaceId: string
  worktreeId: string
  browserPageId: string
  viewportPresetId: BrowserViewportPresetId | null
  onDestroyWebview: () => void
  isActive: boolean
  /** A blank tab shows the import hint on its new tab page, so the tour points there instead. */
  isBlankTab: boolean
  pageActions: BrowserToolbarPageActions
  /** Set on a server's page this desktop hosts: its profiles are that server's and its jar is its own. */
  clientHostEnvironmentId?: string | null
  /** False where another machine's browser renders the page, so this desktop can't switch or import into its session. */
  showProfiles?: boolean
  overflow: BrowserChromeOverflowMenuProps
}

export function BrowserToolbarMenu({
  currentProfileId,
  workspaceId,
  worktreeId,
  browserPageId,
  viewportPresetId,
  onDestroyWebview,
  isActive,
  isBlankTab,
  pageActions,
  clientHostEnvironmentId = null,
  showProfiles = true,
  overflow
}: BrowserToolbarMenuProps): React.JSX.Element {
  const { pageRoute, detectedBrowsers, detectedBrowsersLoaded, fetchDetectedBrowsers } =
    useBrowserPageCookieImport(
      worktreeId,
      clientHostEnvironmentId ? { environmentId: clientHostEnvironmentId, browserPageId } : null
    )
  // The page's own host, not the one Settings › Browser shows.
  const profileHostId = clientHostEnvironmentId
    ? toRuntimeExecutionHostId(clientHostEnvironmentId)
    : LOCAL_EXECUTION_HOST_ID
  const listedProfiles = useAppStore((s) => s.browserSessionProfilesByHostId[profileHostId])
  const browserSessionProfiles = listedProfiles ?? NO_PROFILES
  const fetchBrowserSessionProfiles = useAppStore((s) => s.fetchBrowserSessionProfiles)
  const serverSwitchesProfiles = useAppStore((s) =>
    clientHostEnvironmentId
      ? s.runtimeStatusByEnvironmentId
          .get(clientHostEnvironmentId)
          ?.status?.capabilities?.includes(BROWSER_CLIENT_PROFILE_SWITCH_RUNTIME_CAPABILITY) ===
        true
      : false
  )
  const switchBrowserTabProfile = useAppStore((s) => s.switchBrowserTabProfile)
  const createBrowserSessionProfile = useAppStore((s) => s.createBrowserSessionProfile)
  const importCookiesFromBrowser = useAppStore((s) => s.importCookiesFromBrowser)
  const importCookiesToProfile = useAppStore((s) => s.importCookiesToProfile)
  const browserSessionImportState = useAppStore((s) => s.browserSessionImportState)
  const browserCookieTourStepActive = useAppStore(
    (s) => s.activeContextualTourId === 'browser' && s.activeContextualTourStepIndex === 1
  )
  const browserImportHintHidden = useAppStore((s) => s.browserImportHintHidden)
  const persistedUIReady = useAppStore((s) => s.persistedUIReady)
  // Force the menu open for the tour unless a new tab page is already showing the Import hint.
  const importHintOnPage =
    isBlankTab && shouldShowBrowserImportHint({ persistedUIReady, browserImportHintHidden })
  // The picker replaces the menu it opened from, so the tour stops holding the menu while it shows.
  const [importPickerOpen, setImportPickerOpen] = useState(false)
  const shouldForceMenuOpen =
    showProfiles &&
    browserCookieTourStepActive &&
    isActive &&
    !importHintOnPage &&
    !importPickerOpen

  const [newProfileDialogOpen, setNewProfileDialogOpen] = useState(false)
  const [newProfileName, setNewProfileName] = useState('')
  const [isCreatingProfile, setIsCreatingProfile] = useState(false)
  const [switchingProfile, setSwitchingProfile] = useState(false)
  const [pendingSwitchProfileId, setPendingSwitchProfileId] = useState<string | null | undefined>(
    undefined
  )
  const [menuOpen, setMenuOpen] = useState(false)
  const [siteDisplay, setSiteDisplay] = useState<BrowserPageSiteDisplay | null>(null)
  const mountedRef = useMountedRef()

  const showSiteDisplay = (request: Promise<BrowserPageSiteDisplay | null> | undefined): void => {
    void request?.then((display) => {
      // Tell the address field's zoom chip too; main has no push event for site display.
      publishBrowserPageSiteDisplay({ browserPageId, display })
      if (mountedRef.current) {
        setSiteDisplay(display)
      }
    })
  }
  const zoomPage = (direction: BrowserPageZoomDirection): void =>
    showSiteDisplay(window.api.browser.zoomPage?.({ browserPageId, direction }))
  const setSiteColorScheme = (colorScheme: BrowserSiteColorScheme | null): void =>
    showSiteDisplay(window.api.browser.setPageSiteColorScheme?.({ browserPageId, colorScheme }))

  useEffect(() => {
    if (!menuOpen) {
      return
    }
    return addBrowserPageSiteDisplayListener(browserPageId, (display) => {
      if (mountedRef.current) {
        setSiteDisplay(display)
      }
    })
  }, [browserPageId, menuOpen, mountedRef])

  useLayoutEffect(() => {
    // Why: step 3 falls back to the Import Cookies row inside this menu, so open
    // it only when the tour reaches that step and the hint button is hidden.
    setMenuOpen(shouldForceMenuOpen)
  }, [shouldForceMenuOpen])

  const handleMenuOpenChange = (open: boolean): void => {
    if (shouldForceMenuOpen && !open) {
      return
    }
    if (open) {
      // Why on open: the site changes with every navigation and keyboard zoom, so a cached value goes stale.
      showSiteDisplay(window.api.browser.getPageSiteDisplay?.({ browserPageId }))
    }
    // A failed listing lands as [], since a real one always has Default.
    if (open && showProfiles && !listedProfiles?.length) {
      void fetchBrowserSessionProfiles(profileHostId)
    }
    setMenuOpen(open)
  }

  const handleNewProfileDialogOpenChange = (open: boolean): void => {
    setNewProfileDialogOpen(open)
    if (!open) {
      setNewProfileName('')
    }
  }

  const effectiveProfileId = currentProfileId ?? 'default'

  const defaultProfile = browserSessionProfiles.find((p) => p.id === 'default')
  // Why: Default profile always appears first in the list and cannot be deleted.
  // Non-default profiles follow in their natural order.
  const allProfiles = defaultProfile
    ? [defaultProfile, ...browserSessionProfiles.filter((p) => p.id !== 'default')]
    : browserSessionProfiles

  const handleSwitchProfile = (profileId: string | null): void => {
    const targetId = profileId ?? 'default'
    if (targetId === effectiveProfileId) {
      return
    }
    setPendingSwitchProfileId(profileId)
  }

  // A server's page is switched by that server; a local page's tab switches here.
  const switchPageProfile = async (
    profileId: string | null,
    partition: string | null
  ): Promise<boolean> => {
    if (!clientHostEnvironmentId) {
      // Why: Must destroy before store update. The webviewRegistry is keyed by
      // workspace ID (stable across switches). Without explicit destroy, the mount
      // effect would reclaim the old webview with the stale partition.
      onDestroyWebview()
      // Why: persist the resolved partition alongside the profile so the tab stays
      // isolated even if the renderer profile mirror is later stale (issue #6923).
      switchBrowserTabProfile(workspaceId, profileId, partition)
      return true
    }
    setSwitchingProfile(true)
    const switched = await switchClientHostedBrowserPageProfile(
      clientHostEnvironmentId,
      browserPageId,
      profileId ?? 'default'
    ).then(
      () => true,
      (error: unknown) => {
        toast.error(errorMessage(error))
        return false
      }
    )
    if (mountedRef.current) {
      setSwitchingProfile(false)
    }
    return switched
  }

  const confirmSwitchProfile = async (): Promise<void> => {
    if (pendingSwitchProfileId === undefined) {
      return
    }
    const targetId = pendingSwitchProfileId ?? 'default'
    const profile = browserSessionProfiles.find((p) => p.id === targetId)
    setPendingSwitchProfileId(undefined)
    if (await switchPageProfile(pendingSwitchProfileId, profile?.partition ?? null)) {
      toast.success(
        translate(
          'auto.components.browser.pane.BrowserToolbarMenu.3ccd29d771',
          'Switched to {{value0}} profile',
          { value0: profile?.label ?? 'Default' }
        )
      )
    }
  }

  const handleCreateProfile = async (): Promise<void> => {
    const trimmed = newProfileName.trim()
    if (!trimmed) {
      return
    }

    setIsCreatingProfile(true)
    try {
      const profile = await createBrowserSessionProfile('isolated', trimmed, profileHostId)
      if (!profile) {
        if (mountedRef.current) {
          toast.error(
            translate(
              'auto.components.browser.pane.BrowserToolbarMenu.4d2f9f13a7',
              'Failed to create profile.'
            )
          )
        }
        return
      }

      if (!mountedRef.current) {
        return
      }

      setNewProfileDialogOpen(false)
      setNewProfileName('')

      if (await switchPageProfile(profile.id, profile.partition)) {
        toast.success(
          translate(
            'auto.components.browser.pane.BrowserToolbarMenu.a7a86702b3',
            'Created and switched to {{value0}} profile',
            { value0: profile.label }
          )
        )
      }
    } finally {
      if (mountedRef.current) {
        setIsCreatingProfile(false)
      }
    }
  }

  const handleImportFromBrowser = async (
    browserFamily: string,
    browserProfile?: string
  ): Promise<void> => {
    const result = await importCookiesFromBrowser(
      effectiveProfileId,
      browserFamily,
      browserProfile,
      pageRoute
    )
    if (result.ok) {
      const browser = detectedBrowsers.find((b) => b.family === browserFamily)
      emitBrowserCookieImportToast(
        result.summary,
        browserProfile
          ? translate(
              'auto.components.browser.pane.BrowserToolbarMenu.c5f0e4d3b2a1',
              'Imported {{value0}} cookies from {{value1}} ({{value2}}).',
              {
                value0: result.summary.importedCookies,
                value1: browser?.label ?? browserFamily,
                value2: browserProfile
              }
            )
          : translate(
              'auto.components.browser.pane.BrowserToolbarMenu.d6a1f5e4c3b2',
              'Imported {{value0}} cookies from {{value1}}.',
              {
                value0: result.summary.importedCookies,
                value1: browser?.label ?? browserFamily
              }
            ),
        result
      )
    } else {
      toast.error(result.reason)
    }
  }

  const handleImportFromFile = async (): Promise<void> => {
    const result = await importCookiesToProfile(effectiveProfileId, pageRoute)
    if (result.ok) {
      emitBrowserCookieImportToast(
        result.summary,
        translate(
          'auto.components.browser.pane.BrowserToolbarMenu.53bbe3dab4',
          'Imported {{value0}} cookies from file.',
          { value0: result.summary.importedCookies }
        ),
        result
      )
    } else if (result.reason !== 'canceled') {
      toast.error(result.reason)
    }
  }

  return (
    <>
      <BrowserToolbarMenuDropdown
        browserPageId={browserPageId}
        menuOpen={menuOpen}
        onMenuOpenChange={handleMenuOpenChange}
        profile={
          showProfiles && (!clientHostEnvironmentId || serverSwitchesProfiles)
            ? {
                browserPageId,
                allProfiles,
                switching: switchingProfile,
                effectiveProfileId,
                onSwitchProfile: handleSwitchProfile,
                onNewProfile: () => setNewProfileDialogOpen(true)
              }
            : null
        }
        cookieImport={
          showProfiles
            ? {
                browserPageId,
                effectiveProfileId,
                detectedBrowsers,
                detectedBrowsersLoaded,
                onFetchDetectedBrowsers: () => void fetchDetectedBrowsers(),
                browserSessionImportState,
                pageRoute,
                pickerOpen: importPickerOpen,
                onPickerOpenChange: setImportPickerOpen,
                onImportFromBrowser: (browserFamily, browserProfile) =>
                  void handleImportFromBrowser(browserFamily, browserProfile),
                onImportFromFile: () => void handleImportFromFile()
              }
            : null
        }
        pageActions={pageActions}
        viewportPresetId={viewportPresetId}
        onApplyViewportPreset={(nextId) => applyBrowserViewportPreset(browserPageId, nextId)}
        siteDisplay={siteDisplay}
        onZoomPage={zoomPage}
        onSetSiteColorScheme={setSiteColorScheme}
        overflow={overflow}
      />

      <BrowserToolbarProfileDialogs
        pendingSwitchProfileId={pendingSwitchProfileId}
        onPendingSwitchChange={() => setPendingSwitchProfileId(undefined)}
        onConfirmSwitch={() => void confirmSwitchProfile()}
        newProfileDialogOpen={newProfileDialogOpen}
        onNewProfileDialogOpenChange={handleNewProfileDialogOpenChange}
        newProfileName={newProfileName}
        onNewProfileNameChange={setNewProfileName}
        isCreatingProfile={isCreatingProfile}
        onCreateProfile={() => void handleCreateProfile()}
        onCancelNewProfile={() => {
          setNewProfileDialogOpen(false)
          setNewProfileName('')
        }}
      />
    </>
  )
}
