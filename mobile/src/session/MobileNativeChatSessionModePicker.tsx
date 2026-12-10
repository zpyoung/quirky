import { ClipboardList, FilePenLine, Hand, ShieldAlert, ShieldCheck } from 'lucide-react-native'
import type { LucideIcon } from 'lucide-react-native'
import { colors } from '../theme/mobile-theme'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import type { PickerModeRow } from '../../../src/shared/native-chat-picker-rules'
import { ChoiceRows } from './MobileNativeChatSessionOptionRows'

/** The icon for a mode row's shared icon name; a name this build has no icon for reads as Ask. */
export function pickerModeIcon(iconName: string): LucideIcon {
  switch (iconName) {
    case 'ClipboardList':
      return ClipboardList
    case 'FilePenLine':
      return FilePenLine
    case 'ShieldCheck':
      return ShieldCheck
    case 'ShieldAlert':
      return ShieldAlert
    default:
      return Hand
  }
}

/** The mode drawer's list: icon and name per row, Full access in the warning colour. */
export function ModeRows({
  rows,
  disabled,
  onPick
}: {
  rows: readonly PickerModeRow[]
  disabled: boolean
  onPick: (value: string) => void
}): React.JSX.Element {
  useMobileColorScheme()
  return (
    <ChoiceRows
      grouped
      choices={rows.map((row) => ({
        value: row.value,
        label: row.label,
        description: row.description,
        icon: pickerModeIcon(row.iconName),
        labelColor: row.warning ? colors.statusAmber : undefined
      }))}
      currentValue={rows.find((row) => row.checked)?.value}
      disabled={disabled}
      onPick={onPick}
    />
  )
}
