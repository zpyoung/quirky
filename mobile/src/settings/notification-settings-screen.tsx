import { useState, useCallback, useEffect, type ReactNode } from 'react'
import { AppState, View, Text, Pressable, Switch, ScrollView } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useFocusEffect } from 'expo-router'
import type { NotificationSettingsOperations } from './notification-settings-operations'
import { SettingsScreenHeader } from './SettingsScreenHeader'
import { colors, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import type { NotificationPermissionState } from '../notifications/notification-permissions'

const DEFAULT_PERMISSION_STATE: NotificationPermissionState = {
  granted: false,
  status: 'undetermined',
  canAskAgain: true,
  authorizationReflectsUserChoice: false
}

export default function NotificationsScreen({
  operations,
  onBack,
  description,
  children
}: {
  operations: NotificationSettingsOperations
  onBack: () => void
  description?: string
  children?: (enabled: boolean) => ReactNode
}) {
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [pushEnabled, setPushEnabled] = useState(false)
  const [permissionState, setPermissionState] = useState(DEFAULT_PERMISSION_STATE)

  const refreshSettings = useCallback(async () => {
    const [enabled, permission] = await Promise.all([
      operations.preference(),
      operations.permission()
    ])
    setPushEnabled(enabled.enabled)
    setPermissionState(permission)
    setError(null)
  }, [operations])

  useFocusEffect(
    useCallback(() => {
      void refreshSettings().catch(() =>
        setError('Could not load notification settings. Try again.')
      )
    }, [refreshSettings])
  )

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        void refreshSettings().catch(() =>
          setError('Could not load notification settings. Try again.')
        )
      }
    })
    return () => subscription.remove()
  }, [refreshSettings])

  const togglePush = async (value: boolean) => {
    setError(null)
    setSaving(true)
    try {
      const permission = await operations.permission(value)
      setPermissionState(permission)
      const saved = await operations.preference(value && permission.granted)
      setPushEnabled(saved.enabled)
    } catch {
      setError('Could not save notification settings. Try again.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <NotificationsSettingsView
      enabled={pushEnabled && permissionState.granted}
      notificationsBlocked={permissionState.status === 'denied'}
      saving={saving}
      error={error}
      description={description}
      onBack={onBack}
      onToggle={(value) => void togglePush(value)}
      onOpenSettings={() =>
        void operations
          .openSettings()
          .catch(() => setError('Could not open system settings. Try again.'))
      }
    >
      {children}
    </NotificationsSettingsView>
  )
}

export function NotificationsSettingsView({
  enabled,
  notificationsBlocked = false,
  saving = false,
  error,
  description,
  onBack,
  onToggle,
  onOpenSettings,
  children
}: {
  enabled: boolean
  notificationsBlocked?: boolean
  saving?: boolean
  error?: string | null
  description?: string
  onBack: () => void
  onToggle: (enabled: boolean) => void
  onOpenSettings: () => void
  children?: (enabled: boolean) => ReactNode
}) {
  useMobileColorScheme()
  const insets = useSafeAreaInsets()
  const hint = notificationsBlocked
    ? 'Notifications are disabled in system settings.'
    : (description ??
      'Get notified on this device when an agent needs your input or finishes a task.')

  return (
    <ScrollView
      style={styles.container}
      contentContainerStyle={{
        paddingTop: insets.top + spacing.sm,
        paddingBottom: insets.bottom + spacing.xl
      }}
    >
      <SettingsScreenHeader title="Notifications" onBack={onBack} spacing="flush" />

      {error && (
        <Text accessibilityRole="alert" style={styles.hint}>
          {error}
        </Text>
      )}
      <View style={styles.section}>
        <View style={styles.row}>
          <Text style={styles.rowLabel}>Enable notifications</Text>
          <Switch
            value={enabled}
            testID="notification-enabled"
            accessibilityLabel="Enable notifications"
            disabled={notificationsBlocked || saving}
            onValueChange={onToggle}
            trackColor={{ false: colors.bgRaised, true: colors.textSecondary }}
            thumbColor={colors.textPrimary}
          />
        </View>
        <Text style={styles.hint}>{hint}</Text>
        {notificationsBlocked && (
          <Pressable
            style={({ pressed }) => [
              styles.settingsButton,
              pressed && styles.settingsButtonPressed
            ]}
            testID="notification-system-settings"
            onPress={onOpenSettings}
          >
            <Text style={styles.settingsButtonText}>Open Settings</Text>
          </Pressable>
        )}
      </View>
      {children?.(enabled && !saving)}
    </ScrollView>
  )
}

const styles = themedStyleSheet(() => ({
  container: {
    flex: 1,
    backgroundColor: colors.bgBase,
    padding: spacing.lg
  },
  section: {
    backgroundColor: colors.bgPanel,
    borderRadius: 12,
    overflow: 'hidden'
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm + 2,
    paddingVertical: spacing.md,
    paddingHorizontal: spacing.md + 2
  },
  rowLabel: {
    flex: 1,
    fontSize: typography.bodySize,
    fontWeight: '500',
    color: colors.textPrimary
  },
  hint: {
    fontSize: typography.metaSize,
    color: colors.textMuted,
    lineHeight: 18,
    paddingHorizontal: spacing.md + 2,
    paddingBottom: spacing.md
  },
  settingsButton: {
    alignSelf: 'flex-start',
    marginHorizontal: spacing.md + 2,
    marginBottom: spacing.md,
    paddingVertical: spacing.xs,
    paddingHorizontal: spacing.sm,
    borderRadius: 8,
    backgroundColor: colors.bgRaised
  },
  settingsButtonPressed: {
    opacity: 0.6
  },
  settingsButtonText: {
    color: colors.textPrimary,
    fontSize: typography.metaSize,
    fontWeight: '600'
  }
}))
