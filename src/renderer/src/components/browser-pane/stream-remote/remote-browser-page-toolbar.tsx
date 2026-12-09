import { useState } from 'react'
import { useShortcutLabel } from '@/hooks/useShortcutLabel'
import { BrowserReloadControl } from '../assemble-chrome/browser-reload-control'
import { RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { translate } from '@/i18n/i18n'
import { BrowserChromeToolbar } from '../assemble-chrome/browser-chrome-toolbar'
import { BrowserDisplayChips } from '../assemble-chrome/browser-address-chips'
import { BrowserToolbarMenuDropdown } from '../assemble-chrome/browser-toolbar-menu-dropdown'
import BrowserAddressBar from '../assemble-chrome/BrowserAddressBar'
import type { BrowserAddressBarEditSessionBinding } from '../assemble-chrome/use-browser-address-bar-edit-session'
import type {
  BrowserPageDocLocation,
  BrowserViewportPresetId
} from '../../../../../shared/browser-workspace-types'
import type {
  BrowserPageSiteDisplay,
  BrowserSiteColorScheme
} from '../../../../../shared/browser-site-display'
import type { BrowserPageZoomDirection } from '../../../../../shared/browser-page-zoom'
import { RemoteRuntimeEgressIndicator } from '../assemble-chrome/browser-egress-indicator'
import type { RemoteBrowserAnnotateTools } from './use-remote-browser-page-annotate'

export function RemoteBrowserPageToolbar({
  runtimeEnvironmentId,
  worktreeId,
  browserPageId,
  addressBarValue,
  onAddressBarChange,
  onSubmitAddressBar,
  onNavigateToUrl,
  onOpenWorkspaceDoc,
  addressBarInputRef,
  addressBarEditSession,
  busy,
  loading,
  loadFailed,
  pickerAvailable,
  annotateTools,
  viewportPresetId,
  onApplyViewportPreset,
  siteDisplay,
  onZoomPage,
  onSetSiteColorScheme,
  onOpenExternal,
  onFind,
  canGoBack,
  canGoForward,
  onStop,
  onHardReload,
  onBack,
  onForward,
  onReload
}: {
  runtimeEnvironmentId: string
  worktreeId: string
  browserPageId: string
  addressBarValue: string
  onAddressBarChange: (value: string) => void
  onSubmitAddressBar: () => void
  onNavigateToUrl: (url: string) => void
  /** A previewed-document suggestion opens on a fresh grant instead of navigating the remote guest. */
  onOpenWorkspaceDoc: (docLocation: BrowserPageDocLocation) => void
  addressBarInputRef: React.RefObject<HTMLInputElement | null>
  addressBarEditSession: BrowserAddressBarEditSessionBinding
  busy: boolean
  loading: boolean
  loadFailed: boolean
  pickerAvailable: boolean
  annotateTools: RemoteBrowserAnnotateTools
  viewportPresetId: BrowserViewportPresetId | null
  onApplyViewportPreset: (nextId: BrowserViewportPresetId | null) => void
  siteDisplay: BrowserPageSiteDisplay | null
  onZoomPage?: (direction: BrowserPageZoomDirection) => void
  onSetSiteColorScheme?: (colorScheme: BrowserSiteColorScheme | null) => void
  onOpenExternal: (() => void) | null
  onFind?: () => void
  canGoBack: boolean
  canGoForward: boolean
  onStop?: () => void
  onHardReload?: () => void
  onBack: () => void
  onForward: () => void
  onReload: () => void
}): React.JSX.Element {
  const [reloadMenuOpen, setReloadMenuOpen] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const reloadShortcut = useShortcutLabel('browser.reload')
  const hardReloadShortcut = useShortcutLabel('browser.hardReload')
  const reloadLabel = translate('auto.components.browser.pane.BrowserPane.0e080d820e', 'Reload')
  const stop = loading ? onStop : undefined
  return (
    <BrowserChromeToolbar
      closeTabOwner={{ worktreeId, browserPageId }}
      controls={{
        canGoBack,
        canGoForward,
        goBack: onBack,
        goForward: onForward,
        reload: onReload,
        navigate: onNavigateToUrl
      }}
      addressSlot={
        <BrowserAddressBar
          pageId={addressBarEditSession.pageId}
          value={addressBarValue}
          onChange={onAddressBarChange}
          onSubmit={onSubmitAddressBar}
          onNavigate={onNavigateToUrl}
          onOpenWorkspaceDoc={onOpenWorkspaceDoc}
          inputRef={addressBarInputRef}
          editSession={addressBarEditSession}
          leadingIcon={
            <RemoteRuntimeEgressIndicator
              runtimeEnvironmentId={runtimeEnvironmentId}
              presentation="streamed"
            />
          }
          trailing={
            <BrowserDisplayChips
              display={siteDisplay}
              viewportPresetId={viewportPresetId}
              onResetZoom={onZoomPage ? () => onZoomPage('reset') : undefined}
              onResetViewport={() => onApplyViewportPreset(null)}
            />
          }
          loading={busy || loading}
          loadFailed={loadFailed}
        />
      }
      reloadControl={
        onHardReload ? (
          <BrowserReloadControl
            menuOpen={reloadMenuOpen}
            onMenuOpenChange={setReloadMenuOpen}
            label={stop ? translate('browser.remote.stopLoading', 'Stop loading') : reloadLabel}
            showStop={Boolean(stop)}
            showShortcutHint={!stop}
            reloadShortcut={reloadShortcut}
            hardReloadShortcut={hardReloadShortcut}
            onPrimary={stop ?? onReload}
            onReload={onReload}
            onHardReload={onHardReload}
          />
        ) : (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                size="icon"
                variant="ghost"
                className="h-7 w-7"
                aria-label={reloadLabel}
                onClick={onReload}
              >
                <RefreshCw className="size-4" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom" sideOffset={4}>
              {reloadLabel}
            </TooltipContent>
          </Tooltip>
        )
      }
      elementTools={pickerAvailable ? annotateTools.tools : null}
      markup={annotateTools.markup}
      notes={annotateTools.notes}
      overflowMenu={(overflow) => (
        <BrowserToolbarMenuDropdown
          browserPageId={addressBarEditSession.pageId}
          menuOpen={menuOpen}
          onMenuOpenChange={setMenuOpen}
          profile={null}
          cookieImport={null}
          pageActions={{
            onHardReload,
            onOpenExternal,
            onFind,
            deviceMove: {
              browserPageId,
              worktreeId,
              environmentId: runtimeEnvironmentId,
              destination: 'client'
            }
          }}
          viewportPresetId={viewportPresetId}
          onApplyViewportPreset={onApplyViewportPreset}
          siteDisplay={siteDisplay}
          onZoomPage={onZoomPage}
          onSetSiteColorScheme={onSetSiteColorScheme}
          overflow={overflow}
        />
      )}
    />
  )
}
