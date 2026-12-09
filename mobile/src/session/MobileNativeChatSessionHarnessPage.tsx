import { Pressable, Text, View } from 'react-native'
import { ChevronRight } from 'lucide-react-native'
import { colors, radii, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import { ChoiceRow, SessionOptionCaption } from './MobileNativeChatSessionOptionRows'
import {
  mobileHarnessOlderHostNote,
  mobileHarnessRows,
  type MobileHarnessRosterState,
  type MobileNativeChatHarnessSwitch
} from './mobile-native-chat-harness-switch'

/** The model drawer's way into the harness page, or the note an older host earns instead. */
export function HarnessEntry({
  harnessSwitch,
  currentLabel,
  onOpen
}: {
  harnessSwitch: MobileNativeChatHarnessSwitch
  currentLabel: string
  onOpen: () => void
}): React.JSX.Element {
  useMobileColorScheme()
  if (harnessSwitch.kind === 'older-host') {
    return (
      <View style={styles.spaced}>
        <SessionOptionCaption>
          {mobileHarnessOlderHostNote(harnessSwitch.hostName)}
        </SessionOptionCaption>
      </View>
    )
  }
  return (
    <View style={[styles.group, styles.spaced]}>
      <Pressable
        accessibilityLabel={`Engine, ${currentLabel}`}
        accessibilityRole="button"
        style={({ pressed }) => [styles.entry, pressed && styles.pressed]}
        onPress={onOpen}
      >
        <Text style={styles.entryLabel}>Harness</Text>
        <Text style={styles.entryValue} numberOfLines={1}>
          {currentLabel}
        </Text>
        <ChevronRight size={16} color={colors.textMuted} strokeWidth={2.2} />
      </Pressable>
    </View>
  )
}

/** The harness page's rows: the host's harnesses, with the reason one cannot be picked. */
export function HarnessRows({
  hostName,
  currentAgent,
  roster,
  disabled,
  onPick
}: {
  hostName: string
  currentAgent: string
  roster: MobileHarnessRosterState
  disabled: boolean
  onPick: (agent: string) => void
}): React.JSX.Element {
  useMobileColorScheme()
  if (roster.status === 'loading') {
    return <SessionOptionCaption>Loading engines…</SessionOptionCaption>
  }
  if (roster.status === 'failed') {
    return (
      <SessionOptionCaption>{`Couldn't read the engines on ${hostName}.`}</SessionOptionCaption>
    )
  }
  const rows = mobileHarnessRows({ hostName, currentAgent, entries: roster.entries })
  return (
    <View style={styles.group}>
      {rows.map((row, index) => (
        <ChoiceRow
          key={row.agent}
          label={row.label}
          description={row.disabledReason ?? row.detail ?? undefined}
          selected={row.current}
          disabled={disabled || row.disabledReason !== null}
          grouped
          divided={index < rows.length - 1}
          onPress={() => {
            if (!row.current && !disabled && row.disabledReason === null) {
              onPick(row.agent)
            }
          }}
        />
      ))}
    </View>
  )
}

const styles = themedStyleSheet(() => ({
  group: {
    overflow: 'hidden',
    borderRadius: radii.card,
    backgroundColor: colors.bgRaised
  },
  spaced: {
    marginTop: spacing.md
  },
  entry: {
    minHeight: 50,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: 14,
    paddingVertical: spacing.sm
  },
  entryLabel: {
    flex: 1,
    color: colors.textPrimary,
    fontSize: typography.bodySize,
    fontWeight: '600'
  },
  entryValue: {
    maxWidth: 160,
    color: colors.textSecondary,
    fontSize: typography.bodySize
  },
  pressed: {
    opacity: 0.7
  }
}))
