import { useCallback, useEffect, useRef, useState } from 'react'
import { ScrollView, Text, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useRouter } from 'expo-router'
import { Globe } from 'lucide-react-native'
import { SettingsNavRow } from './SettingsNavRow'
import { SettingsScreenHeader } from './SettingsScreenHeader'
import { settingsScreenStyles } from './settings-screen-styles'
import { PickerModal, type PickerOption } from '../components/PickerModal'
import {
  loadTerminalLinkOpenMode,
  saveTerminalLinkOpenMode,
  type MobileTerminalLinkOpenMode
} from '../storage/preferences'
import { colors, spacing } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'

const LINK_MODE_OPTIONS: PickerOption<MobileTerminalLinkOpenMode>[] = [
  {
    value: 'quirky-browser',
    label: 'Quirky browser on desktop',
    subtitle: 'Open in the streamed browser from your paired desktop.'
  },
  {
    value: 'phone-browser',
    label: 'Phone browser',
    subtitle: 'Open in Safari, Chrome, or another browser on this phone.'
  }
]

function linkModeLabel(mode: MobileTerminalLinkOpenMode): string {
  return (
    LINK_MODE_OPTIONS.find((option) => option.value === mode)?.label ?? LINK_MODE_OPTIONS[0]!.label
  )
}

export default function BrowserSettingsScreen({
  onBack
}: {
  onBack?: () => void
}): React.JSX.Element {
  const router = useRouter()
  const [linkMode, setLinkMode] = useState<MobileTerminalLinkOpenMode>('quirky-browser')
  const [error, setError] = useState<string | null>(null)
  const selectionRevision = useRef(0)
  const failedSelectionRevision = useRef<number | null>(null)
  const savedMode = useRef<MobileTerminalLinkOpenMode>('quirky-browser')
  const hasSaved = useRef(false)

  useEffect(() => {
    let active = true
    void loadTerminalLinkOpenMode().then(
      (mode) => {
        if (!hasSaved.current) {
          savedMode.current = mode
        }
        if (
          active &&
          (selectionRevision.current === 0 ||
            failedSelectionRevision.current === selectionRevision.current)
        ) {
          setLinkMode(savedMode.current)
        }
      },
      () => {
        if (active) {
          setError('Could not load browser preferences. Try again.')
        }
      }
    )
    return () => {
      active = false
    }
  }, [])

  const selectLinkMode = useCallback((mode: MobileTerminalLinkOpenMode) => {
    setError(null)
    const revision = ++selectionRevision.current
    setLinkMode(mode)
    void saveTerminalLinkOpenMode(mode).then(
      () => {
        savedMode.current = mode
        hasSaved.current = true
      },
      () => {
        if (revision === selectionRevision.current) {
          failedSelectionRevision.current = revision
          setLinkMode(savedMode.current)
          setError('Could not save browser preferences. Try again.')
        }
      }
    )
  }, [])

  return (
    <BrowserSettingsView
      linkMode={linkMode}
      error={error}
      onSelect={selectLinkMode}
      onBack={onBack ?? (() => router.back())}
    />
  )
}

export function BrowserSettingsView({
  linkMode,
  error,
  onSelect,
  onBack
}: {
  linkMode: MobileTerminalLinkOpenMode
  error: string | null
  onSelect: (mode: MobileTerminalLinkOpenMode) => void
  onBack: () => void
}) {
  useMobileColorScheme()
  const insets = useSafeAreaInsets()
  const [pickerOpen, setPickerOpen] = useState(false)
  return (
    <View style={[styles.container, { paddingTop: insets.top + spacing.sm }]}>
      <SettingsScreenHeader title="Browser" onBack={onBack} />

      <ScrollView contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false}>
        <Text style={styles.groupHeading}>LINKS</Text>
        <Text style={styles.groupDescription}>
          Choose where HTTP(S) links tapped in terminal output open.
        </Text>
        {error && (
          <Text accessibilityRole="alert" style={styles.groupDescription}>
            {error}
          </Text>
        )}
        <View style={[styles.section, styles.sectionTopGap]}>
          <SettingsNavRow
            accessibilityRole="button"
            accessibilityLabel="Open terminal links"
            icon={<Globe size={16} color={colors.textSecondary} />}
            label="Open terminal links"
            value={linkModeLabel(linkMode)}
            onPress={() => setPickerOpen(true)}
          />
        </View>
      </ScrollView>

      <PickerModal<MobileTerminalLinkOpenMode>
        visible={pickerOpen}
        title="Open terminal links"
        options={LINK_MODE_OPTIONS}
        selected={linkMode}
        onSelect={onSelect}
        onClose={() => setPickerOpen(false)}
      />
    </View>
  )
}

const styles = themedStyleSheet(settingsScreenStyles)
