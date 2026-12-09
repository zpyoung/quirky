import {
  Check,
  Ellipsis,
  FileCode2,
  History,
  Monitor,
  Plus,
  Settings,
  UserRound
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuPortal,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { useAppStore } from '@/store'
import type { BrowserPageCookieImportRoute } from '@/store/slices/browser/browser-slice-contract'
import {
  BrowserToolbarImportCookiesItem,
  type DetectedBrowserEntry
} from './browser-toolbar-import-cookies-item'
import { BrowserCookieImportPicker } from './browser-cookie-import-picker'
import { formatOptionalShortcutLabel } from '@/hooks/useShortcutLabel'
import { BROWSER_FAMILY_LABELS } from '../../../../../shared/constants'
import type {
  BrowserSessionProfile,
  BrowserViewportPresetId
} from '../../../../../shared/browser-workspace-types'
import type {
  BrowserPageSiteDisplay,
  BrowserSiteColorScheme
} from '../../../../../shared/browser-site-display'
import type { BrowserPageZoomDirection } from '../../../../../shared/browser-page-zoom'
import { BROWSER_VIEWPORT_PRESETS } from '../../../../../shared/browser-viewport-presets'
import { translate } from '@/i18n/i18n'
import {
  BrowserChromeFoldedMenuItems,
  type BrowserChromeOverflowMenuProps
} from './browser-chrome-folded-tools'
import {
  BrowserToolbarAppearanceSub,
  BrowserToolbarZoomRow
} from './browser-toolbar-page-display-items'

type BrowserToolbarMenuDropdownProps = {
  browserPageId: string
  menuOpen: boolean
  onMenuOpenChange: (open: boolean) => void
  showProfileSubmenu?: boolean
  switchingProfile?: boolean
  allProfiles: BrowserSessionProfile[]
  effectiveProfileId: string
  onSwitchProfile: (profileId: string | null) => void
  onNewProfile: () => void
  showImportCookies?: boolean
  detectedBrowsers: DetectedBrowserEntry[]
  detectedBrowsersLoaded?: boolean
  /** The page's own jar, which the import fills. */
  pageRoute?: BrowserPageCookieImportRoute | null
  importPickerOpen?: boolean
  onImportPickerOpenChange?: (open: boolean) => void
  onFetchDetectedBrowsers: () => void
  browserSessionImportState: { profileId: string; status: string } | null | undefined
  onImportFromBrowser: (browserFamily: string, browserProfile?: string) => void
  onImportFromFile: () => void
  viewportPresetId: BrowserViewportPresetId | null
  onApplyViewportPreset: (nextId: BrowserViewportPresetId | null) => void
  siteDisplay: BrowserPageSiteDisplay | null
  onZoomPage: (direction: BrowserPageZoomDirection) => void
  onSetSiteColorScheme: (colorScheme: BrowserSiteColorScheme | null) => void
  onOpenSourceFile?: (() => void) | null
  overflow: BrowserChromeOverflowMenuProps
}

function ignoreImportPickerOpenChange(): void {}

export function BrowserToolbarMenuDropdown({
  browserPageId,
  menuOpen,
  onMenuOpenChange,
  showProfileSubmenu = true,
  switchingProfile = false,
  allProfiles,
  effectiveProfileId,
  onSwitchProfile,
  onNewProfile,
  showImportCookies = true,
  detectedBrowsers,
  detectedBrowsersLoaded = true,
  pageRoute = null,
  importPickerOpen = false,
  onImportPickerOpenChange = ignoreImportPickerOpenChange,
  onFetchDetectedBrowsers,
  browserSessionImportState,
  onImportFromBrowser,
  onImportFromFile,
  viewportPresetId,
  onApplyViewportPreset,
  siteDisplay,
  onZoomPage,
  onSetSiteColorScheme,
  onOpenSourceFile = null,
  overflow
}: BrowserToolbarMenuDropdownProps): React.JSX.Element {
  const keybindings = useAppStore((s) => s.keybindings)
  const historyShortcut = formatOptionalShortcutLabel('browser.showHistory', keybindings)
  return (
    <>
      <DropdownMenu modal={false} open={menuOpen} onOpenChange={onMenuOpenChange}>
        <DropdownMenuTrigger asChild>
          <Button
            ref={overflow.triggerRef}
            size="icon"
            variant="ghost"
            className="h-8 w-8"
            title={translate(
              'auto.components.browser.pane.BrowserToolbarMenu.7b838540c7',
              'Browser menu'
            )}
          >
            <Ellipsis className="size-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          className="w-56"
          data-browser-page-menu-id={browserPageId}
          onCloseAutoFocus={overflow.onMenuCloseAutoFocus}
        >
          {showImportCookies ? (
            <BrowserToolbarImportCookiesItem
              effectiveProfileId={effectiveProfileId}
              browserSessionImportState={browserSessionImportState}
              onFetchDetectedBrowsers={onFetchDetectedBrowsers}
              onPickerOpenChange={onImportPickerOpenChange}
              deferUntilClose={overflow.deferUntilClose}
            />
          ) : null}
          {showProfileSubmenu ? (
            <DropdownMenuSub>
              <DropdownMenuSubTrigger disabled={switchingProfile}>
                <UserRound className="mr-2 size-3.5" />
                {translate('browser.toolbar.profile', 'Profile')}
              </DropdownMenuSubTrigger>
              <DropdownMenuPortal>
                <DropdownMenuSubContent>
                  {allProfiles.map((profile) => {
                    const isSelectedProfile = profile.id === effectiveProfileId
                    return (
                      <DropdownMenuItem
                        key={profile.id}
                        onSelect={() =>
                          onSwitchProfile(profile.id === 'default' ? null : profile.id)
                        }
                      >
                        <Check
                          className={`mr-2 size-3.5 shrink-0 ${isSelectedProfile ? 'opacity-100' : 'opacity-0'}`}
                        />
                        <span className="truncate">{profile.label}</span>
                        {profile.source?.browserFamily && (
                          <span className="ml-auto pl-2 text-[11px] text-muted-foreground">
                            {BROWSER_FAMILY_LABELS[profile.source.browserFamily] ??
                              profile.source.browserFamily}
                          </span>
                        )}
                      </DropdownMenuItem>
                    )
                  })}

                  <DropdownMenuSeparator />

                  <DropdownMenuItem onSelect={onNewProfile}>
                    <Plus className="mr-2 size-3.5" />
                    {translate(
                      'auto.components.browser.pane.BrowserToolbarMenu.cf7cdc67ef',
                      'New Profile…'
                    )}
                  </DropdownMenuItem>
                </DropdownMenuSubContent>
              </DropdownMenuPortal>
            </DropdownMenuSub>
          ) : null}

          {showImportCookies || showProfileSubmenu ? <DropdownMenuSeparator /> : null}

          <BrowserChromeFoldedMenuItems
            tools={overflow.tools}
            deferUntilClose={overflow.deferUntilClose}
          />
          {onOpenSourceFile ? (
            <DropdownMenuItem onSelect={onOpenSourceFile}>
              <FileCode2 className="mr-2 size-3.5" />
              {translate(
                'auto.components.editor.HtmlDocPreview.openSourceControl',
                'Open source file'
              )}
            </DropdownMenuItem>
          ) : null}

          <DropdownMenuSeparator />

          <BrowserToolbarZoomRow display={siteDisplay} onZoom={onZoomPage} />
          <BrowserToolbarAppearanceSub
            browserPageId={browserPageId}
            display={siteDisplay}
            onSetColorScheme={onSetSiteColorScheme}
          />
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>
              <Monitor className="mr-2 size-3.5" />
              {translate(
                'auto.components.browser.pane.BrowserToolbarMenu.e5d31de1a9',
                'Viewport Size'
              )}
            </DropdownMenuSubTrigger>
            <DropdownMenuPortal>
              <DropdownMenuSubContent data-browser-page-menu-id={browserPageId}>
                {/* Why: Viewport is a "pick one of N" control, so use a radio group
                  for proper a11y semantics (role="menuitemradio", aria-checked).
                  The "Default" option represents a null preset (no override),
                  encoded as the sentinel string 'default' because
                  DropdownMenuRadioGroup values must be strings. */}
                <DropdownMenuRadioGroup
                  value={viewportPresetId ?? 'default'}
                  onValueChange={(v) =>
                    onApplyViewportPreset(v === 'default' ? null : (v as BrowserViewportPresetId))
                  }
                >
                  <DropdownMenuRadioItem value="default">
                    {translate(
                      'auto.components.browser.pane.BrowserToolbarMenu.ed8f54509d',
                      'Default'
                    )}
                  </DropdownMenuRadioItem>
                  <DropdownMenuSeparator />
                  {BROWSER_VIEWPORT_PRESETS.map((preset) => (
                    <DropdownMenuRadioItem key={preset.id} value={preset.id}>
                      <span className="truncate">{preset.label}</span>
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </DropdownMenuSubContent>
            </DropdownMenuPortal>
          </DropdownMenuSub>

          <DropdownMenuSeparator />

          <DropdownMenuItem
            // Why deferred: focus returning to the ⋯ trigger would otherwise close the dialog at once.
            onSelect={() =>
              overflow.deferUntilClose(() =>
                useAppStore.getState().setBrowserHistoryPageId(browserPageId)
              )
            }
          >
            <History className="mr-2 size-3.5" />
            {translate('browser.history.menuItem', 'History')}
            {historyShortcut ? (
              <DropdownMenuShortcut>{historyShortcut}</DropdownMenuShortcut>
            ) : null}
          </DropdownMenuItem>
          <DropdownMenuItem
            onSelect={() => {
              useAppStore.getState().openSettingsTarget({ pane: 'browser', repoId: null })
              useAppStore.getState().openSettingsPage()
            }}
          >
            <Settings className="mr-2 size-3.5" />
            {translate(
              'auto.components.browser.pane.BrowserToolbarMenu.a771c2b6c8',
              'Browser Settings…'
            )}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {showImportCookies ? (
        <BrowserCookieImportPicker
          open={importPickerOpen}
          onOpenChange={onImportPickerOpenChange}
          anchorRef={overflow.triggerRef}
          browserPageId={browserPageId}
          detectedBrowsers={detectedBrowsers}
          detectedBrowsersLoaded={detectedBrowsersLoaded}
          pageRoute={pageRoute}
          onImportFromBrowser={onImportFromBrowser}
          onImportFromFile={onImportFromFile}
        />
      ) : null}
    </>
  )
}
