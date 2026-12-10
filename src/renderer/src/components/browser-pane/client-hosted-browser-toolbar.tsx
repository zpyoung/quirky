import type { ComponentProps, RefObject } from 'react'
import { convertBrowserPageToWorkspaceDoc } from '@/lib/file-preview'
import { BrowserPageStateChips } from './assemble-chrome/browser-address-chips'
import BrowserAddressBar from './assemble-chrome/BrowserAddressBar'
import { BrowserChromeToolbar } from './assemble-chrome/browser-chrome-toolbar'
import { RemoteRuntimeEgressIndicator } from './assemble-chrome/browser-egress-indicator'
import { BrowserReloadControl } from './assemble-chrome/browser-reload-control'
import { BrowserToolbarMenu } from './assemble-chrome/BrowserToolbarMenu'
import type { ClientHostedBrowserPagePaneProps } from './describe-page/browser-page-types'
import type { BrowserPageReloadActions } from './navigate/use-browser-page-reload-actions'

type Address = Pick<
  ComponentProps<typeof BrowserAddressBar>,
  'value' | 'onChange' | 'inputRef' | 'editSession'
>
type Chrome = ComponentProps<typeof BrowserChromeToolbar>
type ToolbarProps = Pick<
  ClientHostedBrowserPagePaneProps,
  'browserTab' | 'workspaceId' | 'worktreeId' | 'runtimeEnvironmentId' | 'isActive'
> & {
  address: Address
  reload: BrowserPageReloadActions
  tools: {
    tools: Chrome['elementTools']
    markup: Chrome['markup']
    notes: Chrome['notes']
  }
  webviewRef: RefObject<Electron.WebviewTag | null>
  browserProfileId: string | null
  loading: boolean
  showNewTab: boolean
  navigateToUrl: (url: string) => void
  openFind: () => void
}

export function ClientHostedBrowserToolbar({
  browserTab,
  workspaceId,
  worktreeId,
  runtimeEnvironmentId,
  isActive,
  address,
  reload,
  tools,
  webviewRef,
  browserProfileId,
  loading,
  showNewTab,
  navigateToUrl,
  openFind
}: ToolbarProps): React.JSX.Element {
  const viewportPresetId = browserTab.viewportPresetId ?? null
  return (
    <div data-contextual-tour-target="client-hosted-browser-controls">
      <BrowserChromeToolbar
        closeTabOwner={{ worktreeId, browserPageId: browserTab.id }}
        controls={{
          canGoBack: browserTab.canGoBack,
          canGoForward: browserTab.canGoForward,
          goBack: () => webviewRef.current?.goBack(),
          goForward: () => webviewRef.current?.goForward(),
          reload: () => reload.runReloadTrigger('button'),
          navigate: navigateToUrl
        }}
        addressSlot={
          <BrowserAddressBar
            {...address}
            pageId={browserTab.id}
            onSubmit={() => navigateToUrl(address.value)}
            onNavigate={navigateToUrl}
            onOpenWorkspaceDoc={(docLocation) =>
              convertBrowserPageToWorkspaceDoc(browserTab.id, docLocation)
            }
            leadingIcon={
              <RemoteRuntimeEgressIndicator
                runtimeEnvironmentId={runtimeEnvironmentId}
                presentation="client-hosted"
              />
            }
            trailing={
              <BrowserPageStateChips
                browserPageId={browserTab.id}
                url={browserTab.url}
                viewportPresetId={viewportPresetId}
                isActive={isActive}
              />
            }
            loading={loading}
            loadFailed={browserTab.loadError !== null}
          />
        }
        reloadControl={
          <BrowserReloadControl
            menuOpen={reload.reloadMenuOpen}
            onMenuOpenChange={reload.setReloadMenuOpen}
            label={reload.reloadButtonLabel}
            showStop={reload.reloadButtonLabelKind === 'stop'}
            showShortcutHint={reload.reloadButtonLabelKind === 'reload'}
            reloadShortcut={reload.reloadShortcut}
            hardReloadShortcut={reload.hardReloadShortcut}
            onPrimary={() => reload.runReloadTrigger('button')}
            onReload={() => reload.runReloadTrigger('reload')}
            onHardReload={() => reload.runReloadTrigger('hard-reload')}
          />
        }
        elementTools={tools.tools}
        markup={tools.markup}
        notes={tools.notes}
        overflowMenu={(overflow) => (
          <BrowserToolbarMenu
            currentProfileId={browserProfileId}
            workspaceId={workspaceId}
            worktreeId={worktreeId}
            browserPageId={browserTab.id}
            viewportPresetId={viewportPresetId}
            onDestroyWebview={() => {}}
            isActive={isActive}
            isBlankTab={showNewTab}
            pageActions={{
              onFind: openFind,
              onHardReload: () => reload.runReloadTrigger('hard-reload'),
              onOpenDevTools: () =>
                void window.api.browser.openDevTools({ browserPageId: browserTab.id }),
              deviceMove: {
                browserPageId: browserTab.id,
                worktreeId,
                environmentId: runtimeEnvironmentId,
                destination: 'server'
              },
              onOpenExternal: showNewTab
                ? null
                : () => void window.api.shell.openUrl(browserTab.url)
            }}
            clientHostEnvironmentId={runtimeEnvironmentId}
            overflow={overflow}
          />
        )}
      />
    </div>
  )
}
