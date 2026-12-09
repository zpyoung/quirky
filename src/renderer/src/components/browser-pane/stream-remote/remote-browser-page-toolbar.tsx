import { RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { translate } from '@/i18n/i18n'
import { BrowserNavigationControlRow } from '../assemble-chrome/browser-navigation-control-row'
import BrowserAddressBar from '../assemble-chrome/BrowserAddressBar'
import type { BrowserAddressBarEditSessionBinding } from '../assemble-chrome/use-browser-address-bar-edit-session'
import type { BrowserPageDocLocation } from '../../../../../shared/browser-workspace-types'
import { RemoteRuntimeEgressIndicator } from '../assemble-chrome/browser-egress-indicator'
import { MarkupDrawButton } from '../annotate/MarkupDrawButton'
import { BrowserAnnotateSplitButton } from '../assemble-chrome/browser-annotate-split-button'
import type { RemoteBrowserAnnotateTools } from './use-remote-browser-page-annotate'

export function RemoteBrowserPageToolbar({
  runtimeEnvironmentId,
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
  onBack,
  onForward,
  onReload
}: {
  runtimeEnvironmentId: string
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
  onBack: () => void
  onForward: () => void
  onReload: () => void
}): React.JSX.Element {
  return (
    <BrowserNavigationControlRow
      controls={{
        // Why: remote pages report no history depth, so the arrows stay live and a
        // dead-end back/forward RPC is simply a no-op on the host.
        canGoBack: true,
        canGoForward: true,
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
          loading={busy || loading}
          loadFailed={loadFailed}
        />
      }
      reloadControl={
        // Why: no ignore-cache RPC exists for remote pages, and this pane binds no reload chord, so there is
        // nothing truthful to put in a menu or a shortcut hint here — tooltip only.
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              size="icon"
              variant="ghost"
              className="h-7 w-7"
              aria-label={translate(
                'auto.components.browser.pane.BrowserPane.0e080d820e',
                'Reload'
              )}
              onClick={onReload}
            >
              <RefreshCw className="size-4" />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom" sideOffset={4}>
            {translate('auto.components.browser.pane.BrowserPane.0e080d820e', 'Reload')}
          </TooltipContent>
        </Tooltip>
      }
    >
      {pickerAvailable ? (
        <BrowserAnnotateSplitButton
          tools={annotateTools.tools}
          markup={annotateTools.markup}
          notes={annotateTools.notes}
          compact
          showTourAnchors={false}
        />
      ) : (
        <MarkupDrawButton
          onClick={annotateTools.markup.onToggle}
          disabled={annotateTools.markup.disabled}
          active={annotateTools.markup.active}
          surfaceActive={annotateTools.markup.canShowDiscoveryHint}
          className="h-7 w-7"
        />
      )}
    </BrowserNavigationControlRow>
  )
}
