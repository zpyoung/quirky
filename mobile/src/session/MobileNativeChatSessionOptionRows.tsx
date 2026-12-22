// The pill and choice-row primitives the session-option drawers are built from, kept
// beside them so the drawer files stay about layout and apply wiring.

import { Pressable, StyleSheet, Switch, Text, View } from 'react-native'
import { Check, ChevronDown, ChevronUp, type LucideIcon } from 'lucide-react-native'
import { colors, radii, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import {
  sessionOptionValueMarker,
  type SessionOptionDescriptor,
  type SessionOptionValueMarker,
  type SessionOptionValue
} from '../../../src/shared/native-chat-session-options'

/** Muted one-liner above a group — dispatch state, or why a row is locked. */
export function SessionOptionCaption({ children }: { children: string }): React.JSX.Element {
  useMobileColorScheme()
  return <Text style={styles.caption}>{children}</Text>
}

/** A composer pill that opens a drawer: an optional icon, then the label. */
export function ComposerPill({
  label,
  warning = false,
  icon: Icon,
  accessibleName,
  disabled,
  onPress
}: {
  label: string
  warning?: boolean
  icon?: LucideIcon
  accessibleName: string
  disabled: boolean
  onPress: () => void
}): React.JSX.Element {
  useMobileColorScheme()
  return (
    <Pressable
      accessibilityLabel={accessibleName}
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      style={({ pressed }) => [styles.pill, pressed && !disabled && styles.pressed]}
      onPress={onPress}
      disabled={disabled}
      hitSlop={6}
    >
      {Icon ? (
        <Icon
          size={15}
          color={warning ? colors.statusAmber : disabled ? colors.textMuted : colors.textSecondary}
          strokeWidth={2.2}
        />
      ) : null}
      <Text style={styles.pillText} numberOfLines={1} ellipsizeMode="tail">
        <Text
          style={[
            styles.pillLabel,
            warning && styles.pillLabelWarning,
            disabled && styles.pillTextDisabled
          ]}
        >
          {label}
        </Text>
      </Text>
    </Pressable>
  )
}

/** One radio row of a group; the harness list builds its rows from it too. */
export function ChoiceRow({
  label,
  description,
  icon: Icon,
  leading,
  tag,
  selected,
  disabled,
  grouped,
  divided,
  onPress,
  labelColor
}: {
  label: string
  icon?: LucideIcon
  /** A mark that is not a lucide glyph, and a badge after the label. */
  leading?: React.ReactNode
  tag?: React.ReactNode
  description?: string
  selected: boolean
  disabled: boolean
  grouped: boolean
  divided: boolean
  onPress: () => void
  labelColor?: string
}): React.JSX.Element {
  useMobileColorScheme()
  const title = (
    <Text style={[styles.rowLabel, labelColor ? { color: labelColor } : null]}>{label}</Text>
  )
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityState={{ checked: selected, disabled }}
      style={[
        styles.row,
        selected && styles.rowSelected,
        grouped && styles.rowGrouped,
        divided && styles.rowDivided,
        disabled && styles.rowDisabled
      ]}
      onPress={onPress}
      disabled={disabled}
    >
      {Icon ? (
        <Icon size={18} color={labelColor ?? colors.textSecondary} strokeWidth={2.2} />
      ) : null}
      {leading}
      <View style={styles.rowBody}>
        {tag ? (
          <View style={styles.rowTitle}>
            {title}
            {tag}
          </View>
        ) : (
          title
        )}
        {description ? (
          <Text style={styles.rowDescription} numberOfLines={2}>
            {description}
          </Text>
        ) : null}
      </View>
      {selected ? <Check size={18} color={colors.textPrimary} strokeWidth={2.4} /> : null}
    </Pressable>
  )
}

function ToggleRow({
  label,
  checked,
  marker,
  disabled,
  grouped,
  onToggle
}: {
  label: string
  checked: boolean
  /** Where the rendered value came from, or null once something picked it. */
  marker: SessionOptionValueMarker | null
  disabled: boolean
  grouped: boolean
  onToggle: (next: boolean) => void
}): React.JSX.Element {
  useMobileColorScheme()
  return (
    <View style={[styles.row, grouped && styles.rowGrouped, disabled && styles.rowDisabled]}>
      <View style={styles.rowBody}>
        <Text style={styles.rowLabel}>{label}</Text>
      </View>
      {marker === 'default' ? <Text style={styles.rowMarker}>Default</Text> : null}
      <Switch
        accessibilityLabel={label}
        value={checked}
        onValueChange={onToggle}
        disabled={disabled}
        trackColor={{ false: colors.bgRaised, true: colors.textSecondary }}
        thumbColor={colors.textPrimary}
      />
    </View>
  )
}

function ActionRow({
  label,
  disabled,
  grouped,
  onPress
}: {
  label: string
  disabled: boolean
  grouped: boolean
  onPress: () => void
}): React.JSX.Element {
  useMobileColorScheme()
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      style={[styles.row, grouped && styles.rowGrouped, disabled && styles.rowDisabled]}
      onPress={onPress}
      disabled={disabled}
    >
      <View style={styles.rowBody}>
        <Text style={styles.rowLabel}>{label}</Text>
      </View>
    </Pressable>
  )
}

export type ChoiceRowItem = {
  value: string
  label: string
  description?: string
  icon?: LucideIcon
  /** A choice whose name reads in a colour of its own, as Full access does. */
  labelColor?: string
}

/** One radio row per choice; `dividedLast` keeps the rule under the last row when more follows. */
export function ChoiceRows({
  choices,
  currentValue,
  disabled,
  grouped = false,
  dividedLast = false,
  onPick
}: {
  choices: readonly ChoiceRowItem[]
  currentValue: string | undefined
  disabled: boolean
  grouped?: boolean
  dividedLast?: boolean
  onPick: (value: string) => void
}): React.JSX.Element {
  useMobileColorScheme()
  return (
    <>
      {choices.map((choice, index) => (
        <ChoiceRow
          key={choice.value}
          label={choice.label}
          description={choice.description}
          icon={choice.icon}
          selected={choice.value === currentValue}
          disabled={disabled}
          grouped={grouped}
          divided={grouped && (dividedLast || index < choices.length - 1)}
          onPress={() => onPick(choice.value)}
          labelColor={choice.labelColor}
        />
      ))}
    </>
  )
}

/** The row that unfolds the older models in place. */
export function MoreModelsRow({
  count,
  expanded,
  divided,
  onPress
}: {
  count: number
  expanded: boolean
  divided: boolean
  onPress: () => void
}): React.JSX.Element {
  useMobileColorScheme()
  const Chevron = expanded ? ChevronUp : ChevronDown
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ expanded }}
      style={({ pressed }) => [
        styles.moreRow,
        divided && styles.rowDivided,
        pressed && styles.pressed
      ]}
      onPress={onPress}
    >
      <Text style={styles.moreLabel}>{expanded ? 'Fewer models' : `More models (${count})`}</Text>
      <Chevron size={16} color={colors.textMuted} strokeWidth={2.2} />
    </Pressable>
  )
}

export function DescriptorRows({
  descriptor,
  disabled,
  grouped = false,
  onSetOption,
  onInvokeAction,
  choiceLabelColor
}: {
  descriptor: SessionOptionDescriptor
  disabled: boolean
  grouped?: boolean
  onSetOption: (value: SessionOptionValue) => void
  onInvokeAction?: () => void
  /** A choice whose name reads in a colour of its own, as Full access does. */
  choiceLabelColor?: (value: string) => string | undefined
}): React.JSX.Element {
  useMobileColorScheme()
  const locked = disabled || !descriptor.settable
  // Why: flip-only without a baseline is an action — never claim On/Off.
  if (descriptor.action?.type === 'toggle-command' && onInvokeAction) {
    return (
      <ActionRow
        label={`Toggle ${descriptor.label.toLowerCase()}`}
        disabled={locked}
        grouped={grouped}
        onPress={onInvokeAction}
      />
    )
  }
  // Why: agent-picker opens the TUI; it is not a set of radio choices.
  if (descriptor.action?.type === 'agent-picker' && onInvokeAction) {
    return (
      <ActionRow
        label="Choose in agent picker…"
        disabled={locked}
        grouped={grouped}
        onPress={onInvokeAction}
      />
    )
  }
  // One switch, not an On/Off pair: the option is binary. The value always
  // renders; the marker is what keeps an unpicked one from reading as confirmed,
  // since the switch itself cannot say "nobody said".
  if (descriptor.kind.type === 'boolean') {
    return (
      <ToggleRow
        label={descriptor.label}
        checked={descriptor.kind.currentValue}
        marker={sessionOptionValueMarker(descriptor)}
        disabled={locked}
        grouped={grouped}
        onToggle={(next) => onSetOption(next)}
      />
    )
  }
  const { currentValue, choices } = descriptor.kind
  return (
    <ChoiceRows
      choices={choices.map((choice) => ({
        ...choice,
        labelColor: choiceLabelColor?.(choice.value)
      }))}
      currentValue={currentValue}
      disabled={locked}
      grouped={grouped}
      onPick={onSetOption}
    />
  )
}

const styles = themedStyleSheet(() => ({
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    height: 38,
    flexShrink: 1,
    paddingHorizontal: 14,
    borderRadius: 19,
    backgroundColor: colors.composerControl
  },
  pillText: {
    flexShrink: 1,
    fontSize: typography.bodySize
  },
  pillLabel: {
    color: colors.textPrimary,
    fontWeight: '500'
  },
  pillLabelWarning: {
    color: colors.statusAmber
  },
  pillTextDisabled: {
    color: colors.textMuted
  },
  pressed: {
    opacity: 0.7
  },
  caption: {
    color: colors.textMuted,
    fontSize: typography.metaSize,
    paddingHorizontal: spacing.md,
    paddingBottom: spacing.xs
  },
  rowMarker: {
    color: colors.textMuted,
    fontSize: typography.metaSize
  },
  row: {
    flexDirection: 'row',
    gap: spacing.sm,
    paddingHorizontal: 14,
    paddingVertical: spacing.sm,
    minHeight: 50,
    alignItems: 'center',
    borderRadius: radii.card,
    backgroundColor: colors.bgRaised,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    marginBottom: spacing.xs
  },
  rowSelected: {
    borderColor: colors.textSecondary
  },
  rowGrouped: {
    marginBottom: 0,
    borderWidth: 0,
    borderRadius: 0,
    backgroundColor: 'transparent'
  },
  rowDivided: {
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.composerBorder
  },
  rowDisabled: {
    opacity: 0.5
  },
  rowTitle: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm
  },
  rowBody: {
    flex: 1,
    gap: 2
  },
  rowLabel: {
    color: colors.textPrimary,
    fontSize: typography.bodySize,
    fontWeight: '600'
  },
  rowDescription: {
    color: colors.textSecondary,
    fontSize: typography.metaSize
  },
  moreRow: {
    minHeight: 50,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: 14,
    paddingVertical: spacing.sm
  },
  moreLabel: {
    flex: 1,
    color: colors.textPrimary,
    fontSize: typography.bodySize,
    fontWeight: '600'
  }
}))
