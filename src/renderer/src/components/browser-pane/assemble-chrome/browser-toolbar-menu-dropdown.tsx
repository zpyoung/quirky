import {
  Ellipsis,
  ExternalLink,
  History,
  Monitor,
  RotateCcw,
  Search,
  Settings,
  SquareCode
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
import {
  BrowserToolbarImportCookiesItem,
  type BrowserToolbarImportCookiesProps
} from './browser-toolbar-import-cookies-item'
import { BrowserCookieImportPicker } from './browser-cookie-import-picker'
import { formatOptionalShortcutLabel } from '@/hooks/useShortcutLabel'
import type { BrowserViewportPresetId } from '../../../../../shared/browser-workspace-types'
import type {
  BrowserPageSiteDisplay,
  BrowserSiteColorScheme
} from '../../../../../shared/browser-site-display'
import type { BrowserPageZoomDirection } from '../../../../../shared/browser-page-zoom'
import { BROWSER_VIEWPORT_PRESETS } from '../../../../../shared/browser-viewport-presets'
import { translate } from '@/i18n/i18n'
import type { BrowserChromeOverflowMenuProps } from './browser-chrome-toolbar'
import {
  BrowserToolbarAppearanceSub,
  BrowserToolbarZoomRow
} from './browser-toolbar-page-display-items'
import {
  BrowserToolbarProfileSub,
  type BrowserToolbarProfileSubProps
} from './browser-toolbar-profile-sub'
import { BrowserPageDeviceMoveItem } from '../browser-page-device-move-item'
import type { BrowserPageDeviceMoveTarget } from '../browser-page-device-move'

/** Page actions that used to be toolbar buttons or hidden behind a right-click on Reload. */
export type BrowserToolbarPageActions = {
  onFind?: () => void
  onHardReload?: () => void
  onOpenDevTools?: () => void
  deviceMove?: BrowserPageDeviceMoveTarget
  /** Null when the page has no address another browser could open. */
  onOpenExternal: (() => void) | null
}

type BrowserToolbarMenuDropdownProps = {
  browserPageId: string
  menuOpen: boolean
  onMenuOpenChange: (open: boolean) => void
  /** The page's host's profiles; null where that host can't switch this page. */
  profile: BrowserToolbarProfileSubProps | null
  /** Null where another machine's browser renders the page, so this desktop can't import into its jar. */
  cookieImport: BrowserToolbarImportCookiesProps | null
  pageActions: BrowserToolbarPageActions
  viewportPresetId: BrowserViewportPresetId | null
  onApplyViewportPreset: (nextId: BrowserViewportPresetId | null) => void
  siteDisplay: BrowserPageSiteDisplay | null
  onZoomPage?: (direction: BrowserPageZoomDirection) => void
  onSetSiteColorScheme?: (colorScheme: BrowserSiteColorScheme | null) => void
  overflow: BrowserChromeOverflowMenuProps
}

export function BrowserToolbarMenuDropdown({
  browserPageId,
  menuOpen,
  onMenuOpenChange,
  profile,
  cookieImport,
  pageActions,
  viewportPresetId,
  onApplyViewportPreset,
  siteDisplay,
  onZoomPage,
  onSetSiteColorScheme,
  overflow
}: BrowserToolbarMenuDropdownProps): React.JSX.Element {
  const keybindings = useAppStore((s) => s.keybindings)
  const historyShortcut = formatOptionalShortcutLabel('browser.showHistory', keybindings)
  const findShortcut = formatOptionalShortcutLabel('browser.find', keybindings)
  const hardReloadShortcut = formatOptionalShortcutLabel('browser.hardReload', keybindings)
  const { onFind, onHardReload, onOpenDevTools } = pageActions
  const menuLabel = translate(
    'auto.components.browser.pane.BrowserToolbarMenu.7b838540c7',
    'Browser menu'
  )
  return (
    <>
      <DropdownMenu modal={false} open={menuOpen} onOpenChange={onMenuOpenChange}>
        <DropdownMenuTrigger asChild>
          <Button
            ref={overflow.triggerRef}
            size="icon"
            variant="ghost"
            className="h-7 w-7"
            title={menuLabel}
            aria-label={menuLabel}
          >
            <Ellipsis className="size-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          className="w-60"
          data-browser-page-menu-id={browserPageId}
          onCloseAutoFocus={overflow.onMenuCloseAutoFocus}
        >
          {/* Logins first: without cookies or the right profile, most sites are unusable. */}
          {cookieImport ? (
            <BrowserToolbarImportCookiesItem
              effectiveProfileId={cookieImport.effectiveProfileId}
              browserSessionImportState={cookieImport.browserSessionImportState}
              onFetchDetectedBrowsers={cookieImport.onFetchDetectedBrowsers}
              onPickerOpenChange={cookieImport.onPickerOpenChange}
              deferUntilClose={overflow.deferUntilClose}
            />
          ) : null}
          {profile ? <BrowserToolbarProfileSub {...profile} /> : null}
          {cookieImport || profile ? <DropdownMenuSeparator /> : null}
          {onFind ? (
            <DropdownMenuItem onSelect={() => overflow.deferUntilClose(onFind)}>
              <Search className="mr-2 size-3.5" />
              {translate('browser.toolbar.findOnPage', 'Find on page')}
              {findShortcut ? <DropdownMenuShortcut>{findShortcut}</DropdownMenuShortcut> : null}
            </DropdownMenuItem>
          ) : null}
          {onZoomPage ? <BrowserToolbarZoomRow display={siteDisplay} onZoom={onZoomPage} /> : null}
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
                {/* Radix radio values must be strings, so the null preset is encoded as 'default'. */}
                <DropdownMenuRadioGroup
                  value={viewportPresetId ?? 'default'}
                  onValueChange={(v) =>
                    onApplyViewportPreset(
                      BROWSER_VIEWPORT_PRESETS.find((preset) => preset.id === v)?.id ?? null
                    )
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
          {onSetSiteColorScheme ? (
            <BrowserToolbarAppearanceSub
              browserPageId={browserPageId}
              display={siteDisplay}
              onSetColorScheme={onSetSiteColorScheme}
            />
          ) : null}

          <DropdownMenuSeparator />

          {onHardReload ? (
            <DropdownMenuItem onSelect={onHardReload}>
              <RotateCcw className="mr-2 size-3.5" />
              {translate('auto.components.browser.pane.BrowserPane.a1f3c2e4b5', 'Hard Reload')}
              {hardReloadShortcut ? (
                <DropdownMenuShortcut>{hardReloadShortcut}</DropdownMenuShortcut>
              ) : null}
            </DropdownMenuItem>
          ) : null}
          {onOpenDevTools ? (
            <DropdownMenuItem onSelect={onOpenDevTools}>
              <SquareCode className="mr-2 size-3.5" />
              {translate(
                'auto.components.browser.pane.BrowserPane.ec75d0c412',
                'Open browser devtools'
              )}
            </DropdownMenuItem>
          ) : null}
          {pageActions.deviceMove ? (
            <BrowserPageDeviceMoveItem target={pageActions.deviceMove} />
          ) : null}
          <DropdownMenuItem
            disabled={!pageActions.onOpenExternal}
            onSelect={() => pageActions.onOpenExternal?.()}
          >
            <ExternalLink className="mr-2 size-3.5" />
            {translate(
              'auto.components.browser.pane.BrowserPane.0f41bf80c7',
              'Open in default browser'
            )}
          </DropdownMenuItem>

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
      {cookieImport ? (
        <BrowserCookieImportPicker
          open={cookieImport.pickerOpen}
          onOpenChange={cookieImport.onPickerOpenChange}
          anchorRef={overflow.triggerRef}
          browserPageId={cookieImport.browserPageId}
          detectedBrowsers={cookieImport.detectedBrowsers}
          detectedBrowsersLoaded={cookieImport.detectedBrowsersLoaded}
          pageRoute={cookieImport.pageRoute}
          onImportFromBrowser={cookieImport.onImportFromBrowser}
          onImportFromFile={cookieImport.onImportFromFile}
        />
      ) : null}
    </>
  )
}
