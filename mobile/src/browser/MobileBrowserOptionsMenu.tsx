import { ChevronRight, Copy, ExternalLink, Keyboard, Monitor } from 'lucide-react-native'
import { ActionSheetModal } from '../components/ActionSheetModal'
import { useClipboardWriter } from '../platform/clipboard'
import { openExternalLink } from '../platform/external-link'
import {
  MobileBrowserPointerModifiers,
  type BrowserPointerModifier
} from './MobileBrowserPointerModifiers'
import type { MobileBrowserViewMode } from './browser-screencast-request'

export function MobileBrowserOptionsMenu({
  url,
  mode,
  canGoForward,
  disabled,
  showTextBox,
  pointerModifiers,
  onClose,
  onForward,
  onSelectMode,
  onToggleTextBox,
  onTogglePointerModifier,
  onToast
}: {
  url: string
  mode: MobileBrowserViewMode
  canGoForward: boolean
  disabled: boolean
  showTextBox: boolean
  pointerModifiers: BrowserPointerModifier[]
  onClose: () => void
  onForward: () => void
  onSelectMode: (mode: MobileBrowserViewMode) => void
  onToggleTextBox: () => void
  onTogglePointerModifier: (modifier: BrowserPointerModifier) => void
  onToast: (message: string) => void
}) {
  const clipboard = useClipboardWriter()
  return (
    <ActionSheetModal
      visible
      title="Browser"
      actions={[
        {
          label: 'Forward',
          icon: ChevronRight,
          disabled: disabled || !canGoForward,
          onPress: onForward
        },
        {
          label: mode === 'mobile' ? 'Desktop site' : 'Mobile site',
          icon: Monitor,
          disabled,
          onPress: () => onSelectMode(mode === 'mobile' ? 'web' : 'mobile')
        },
        {
          label: 'Copy address',
          icon: Copy,
          disabled: !url,
          onPress: () =>
            void clipboard.writeText(url).then(
              () => onToast('Address copied'),
              () => onToast('Could not copy the address')
            )
        },
        ...(/^https?:\/\//i.test(url)
          ? [
              {
                label: 'Open in system browser',
                icon: ExternalLink,
                onPress: () => openExternalLink(url)
              }
            ]
          : []),
        {
          label: showTextBox ? 'Hide text box' : 'Send a block of text',
          icon: Keyboard,
          disabled,
          onPress: onToggleTextBox
        }
      ]}
      onClose={onClose}
    >
      <MobileBrowserPointerModifiers
        disabled={disabled}
        selectedModifiers={pointerModifiers}
        onToggle={onTogglePointerModifier}
      />
    </ActionSheetModal>
  )
}
