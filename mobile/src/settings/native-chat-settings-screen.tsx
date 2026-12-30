import { View, Text, ScrollView, Switch } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useRouter } from 'expo-router'
import { SettingsScreenHeader } from './SettingsScreenHeader'
import { settingsScreenStyles } from './settings-screen-styles'
import { colors, spacing } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import {
  useMobileDefaultSessionViewPreference,
  type MobileDefaultSessionViewPreference
} from '../session/use-mobile-default-session-view-preference'

export default function NativeChatSettingsScreen({ onBack }: { onBack?: () => void }) {
  const router = useRouter()
  const preference = useMobileDefaultSessionViewPreference()
  return <ChatSettingsView {...preference} onBack={onBack ?? (() => router.back())} />
}

export function ChatSettingsView({
  defaultView,
  setDefaultView,
  onBack
}: MobileDefaultSessionViewPreference & { onBack: () => void }) {
  useMobileColorScheme()
  const insets = useSafeAreaInsets()
  const chatDefault = defaultView === 'chat'

  return (
    <View style={[styles.container, { paddingTop: insets.top + spacing.sm }]}>
      <SettingsScreenHeader title="Chat UI" onBack={onBack} />

      <ScrollView
        contentContainerStyle={{ paddingBottom: insets.bottom + spacing.lg }}
        showsVerticalScrollIndicator={false}
      >
        <Text style={styles.groupHeading}>DEFAULT VIEW</Text>
        <Text style={styles.groupDescription}>
          Choose how supported agent sessions (Claude, Codex, and other chat-capable agents) open on
          this device. Terminal shows the raw CLI; Chat UI shows a chat interface like the desktop
          app. You can still switch any individual session from its long-press menu.
        </Text>
        <View style={[styles.section, styles.sectionTopGap]}>
          <View style={styles.row}>
            <View style={styles.rowContent}>
              <Text style={styles.rowLabel}>Open sessions in Chat UI</Text>
              <Text style={styles.rowSublabel}>{chatDefault ? 'On' : 'Off'}</Text>
            </View>
            <Switch
              accessibilityLabel="Open sessions in Chat UI"
              value={chatDefault}
              onValueChange={(next) => setDefaultView(next ? 'chat' : 'terminal')}
              trackColor={{ false: colors.bgRaised, true: colors.textSecondary }}
              thumbColor={colors.textPrimary}
            />
          </View>
        </View>
      </ScrollView>
    </View>
  )
}

const styles = themedStyleSheet(settingsScreenStyles)
