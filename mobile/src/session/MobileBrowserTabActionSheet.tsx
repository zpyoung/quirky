import { ChevronLeft, ChevronRight, Copy, ExternalLink, RefreshCw, X } from 'lucide-react-native'
import { useClipboardWriter } from '../platform/clipboard'
import { openExternalLink } from '../platform/external-link'
import {
  redactKagiSessionToken,
  resolveRemoteFailureExternalUrl
} from '../../../src/shared/browser-url'
import type { MobileSessionTab } from './mobile-session-route-types'
import { ActionSheetModal, type ActionSheetAction } from '../components/ActionSheetModal'
import { getMobileSessionTabTitle } from './mobile-terminal-tab-agent'

type BrowserTab = Extract<MobileSessionTab, { type: 'browser' }>
export type MobileBrowserNavigationMethod =
  | 'browser.back'
  | 'browser.forward'
  | 'browser.reload'
  | 'browser.hardReload'
  | 'browser.stop'

/** Keeps browser-tab navigation actions out of the session route while preserving
 *  the target captured at the moment each drawer action is pressed. */
export function MobileBrowserTabActionSheet(props: {
  target: BrowserTab | null
  loadControlsSupported?: boolean
  onToast?: (message: string, durationMs?: number) => void
  onClose: () => void
  onNavigate: (target: BrowserTab, method: MobileBrowserNavigationMethod) => void
  onCloseTab: (target: BrowserTab) => void
  /** Rendered after Close — receives the open tab's id so the session route's
   *  bulk-close builder can resolve the anchor itself. */
  bulkCloseActions?: (anchorTabId: string | undefined, dismiss: () => void) => ActionSheetAction[]
}): React.JSX.Element {
  const {
    target,
    onClose,
    onNavigate,
    onCloseTab,
    bulkCloseActions,
    loadControlsSupported,
    onToast
  } = props
  const clipboard = useClipboardWriter()
  const url = target && /^https?:\/\//i.test(target.url) ? redactKagiSessionToken(target.url) : null
  const externalUrl = url ? resolveRemoteFailureExternalUrl(url) : null
  const streamTarget = target?.clientHost ? null : target
  return (
    <ActionSheetModal
      visible={target != null}
      title={target ? getMobileSessionTabTitle(target) : 'Browser'}
      actions={[
        ...(streamTarget?.canGoBack
          ? [
              {
                label: 'Back',
                icon: ChevronLeft,
                onPress: () => {
                  const current = target
                  onClose()
                  if (current) {
                    onNavigate(current, 'browser.back')
                  }
                }
              }
            ]
          : []),
        ...(streamTarget?.canGoForward
          ? [
              {
                label: 'Forward',
                icon: ChevronRight,
                onPress: () => {
                  const current = target
                  onClose()
                  if (current) {
                    onNavigate(current, 'browser.forward')
                  }
                }
              }
            ]
          : []),
        ...(streamTarget
          ? [
              {
                label: 'Reload',
                icon: RefreshCw,
                onPress: () => {
                  onClose()
                  onNavigate(streamTarget, 'browser.reload')
                }
              }
            ]
          : []),
        ...(streamTarget && loadControlsSupported
          ? [
              ...(streamTarget.loading
                ? [
                    {
                      label: 'Stop',
                      icon: X,
                      onPress: () => onNavigate(streamTarget, 'browser.stop')
                    }
                  ]
                : []),
              {
                label: 'Hard reload',
                icon: RefreshCw,
                onPress: () => onNavigate(streamTarget, 'browser.hardReload')
              }
            ]
          : []),
        ...(url
          ? [
              {
                label: 'Copy link',
                icon: Copy,
                onPress: () => {
                  void clipboard.writeText(url).then(
                    () => onToast?.('Link copied'),
                    () => onToast?.('Could not copy the link')
                  )
                }
              },
              ...(externalUrl
                ? [
                    {
                      label: 'Open in browser',
                      icon: ExternalLink,
                      onPress: () => openExternalLink(externalUrl)
                    }
                  ]
                : [])
            ]
          : []),
        {
          label: 'Close',
          destructive: true,
          onPress: () => {
            const current = target
            onClose()
            if (current) {
              onCloseTab(current)
            }
          }
        },
        ...(bulkCloseActions?.(target?.id, onClose) ?? [])
      ]}
      onClose={onClose}
    />
  )
}
