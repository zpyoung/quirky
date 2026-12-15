import { useState } from 'react'
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native'
import { Check } from 'lucide-react-native'
import { MobileMarkdown } from '../../components/MobileMarkdown'
import { TEXT_INPUT_FONT_SIZE } from '../../platform/text-input-font-size'
import { colors, paletteForScheme, radii, spacing, typography } from '../../theme/mobile-theme'
import type { ChatActionStyle } from '../../../../src/shared/plugins/chat-workflow'
import { themedStyleSheet } from '../../theme/themed-styles'
import { useMobileColorScheme } from '../../theme/use-mobile-color-scheme'
import { MobileNativeChatVisualFrame } from '../MobileNativeChatVisualFrame'

/** Agent markdown, drawn by the chat's own markdown renderer. */
export function WorkflowMarkdown({ text }: { text: string }): React.JSX.Element {
  useMobileColorScheme()
  return <MobileMarkdown content={text} />
}

/** Agent HTML, which draws only in the chat's sealed visual frame and never in the page. */
export function WorkflowPreview({
  html,
  title,
  onPoint
}: {
  html: string
  title: string
  onPoint?: (value: string) => void
}): React.JSX.Element | null {
  useMobileColorScheme()
  const [failed, setFailed] = useState(false)
  const [picking, toggle] = useState(false)
  const [size, measure] = useState({ width: 1, height: 1 })
  if (failed) {
    return null
  }
  return (
    <View>
      {onPoint ? (
        <WorkflowButton
          label={picking ? 'Cancel selection' : 'Pick position'}
          disabled={false}
          onPress={() => toggle(!picking)}
        />
      ) : null}
      <View style={styles.preview} onLayout={(e) => measure(e.nativeEvent.layout)}>
        <MobileNativeChatVisualFrame
          html={html}
          title={title}
          mode="inline"
          onFailed={() => setFailed(true)}
        />
        {picking && onPoint ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Select a position on this preview"
            style={StyleSheet.absoluteFill}
            onPress={({ nativeEvent: { locationX, locationY } }) => {
              onPoint(
                `${Math.round((locationX * 100) / size.width)},${Math.round((locationY * 100) / size.height)}`
              )
              toggle(false)
            }}
          />
        ) : null}
      </View>
    </View>
  )
}

export function WorkflowChoiceRow({
  label,
  description,
  badge,
  selected,
  multi = false,
  disabled,
  onPress,
  children
}: {
  label: string
  description?: string
  badge?: string
  selected: boolean
  multi?: boolean
  disabled: boolean
  onPress: () => void
  children?: React.ReactNode
}): React.JSX.Element {
  useMobileColorScheme()
  return (
    <View>
      <Pressable
        style={[styles.choice, selected && styles.choiceSelected]}
        disabled={disabled}
        accessibilityRole={multi ? 'checkbox' : 'radio'}
        accessibilityState={{ checked: selected, disabled }}
        onPress={onPress}
      >
        <View
          style={[
            styles.check,
            multi ? styles.checkSquare : styles.checkCircle,
            selected && styles.checkOn
          ]}
        >
          {selected ? <Check size={12} color={colors.bgBase} strokeWidth={3} /> : null}
        </View>
        <View style={styles.choiceBody}>
          <Text style={styles.choiceLabel}>
            {label}
            {badge ? <Text style={styles.badge}>{`  ${badge}`}</Text> : null}
          </Text>
          {description ? <Text style={styles.choiceDescription}>{description}</Text> : null}
        </View>
      </Pressable>
      {children}
    </View>
  )
}

export function WorkflowTextField({
  value,
  onChangeText,
  placeholder,
  disabled,
  multiline = true
}: {
  value: string
  onChangeText: (text: string) => void
  placeholder: string
  disabled: boolean
  multiline?: boolean
}): React.JSX.Element {
  useMobileColorScheme()
  return (
    <TextInput
      style={[styles.input, multiline && styles.inputMultiline]}
      value={value}
      editable={!disabled}
      onChangeText={onChangeText}
      accessibilityLabel={placeholder}
      placeholder={placeholder}
      placeholderTextColor={colors.textMuted}
      multiline={multiline}
    />
  )
}

export function WorkflowButton({
  label,
  onPress,
  disabled,
  variant
}: {
  label: string
  onPress: () => void
  disabled: boolean
  variant?: ChatActionStyle
}): React.JSX.Element {
  useMobileColorScheme()
  return (
    <Pressable
      style={[
        styles.button,
        variant === 'warning'
          ? styles.buttonWarning
          : variant === 'primary'
            ? styles.buttonPrimary
            : styles.buttonQuiet,
        disabled && styles.buttonDisabled
      ]}
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={label}
    >
      <Text
        style={[
          styles.buttonText,
          variant === 'primary' && styles.buttonTextPrimary,
          variant === 'warning' && styles.buttonTextWarning
        ]}
      >
        {label}
      </Text>
    </Pressable>
  )
}

export function WorkflowActionRow({
  error,
  children
}: {
  error: string | null
  children: React.ReactNode
}): React.JSX.Element {
  useMobileColorScheme()
  return (
    <View>
      {error ? <Text style={styles.error}>{error}</Text> : null}
      <View style={styles.actions}>{children}</View>
    </View>
  )
}

export const workflowStyles = themedStyleSheet(() => ({
  section: { gap: spacing.xs, marginBottom: spacing.md },
  heading: {
    color: colors.textPrimary,
    fontSize: typography.bodySize + 1,
    fontWeight: '600'
  },
  eyebrow: {
    color: colors.textMuted,
    fontSize: typography.metaSize,
    fontWeight: '600',
    textTransform: 'uppercase'
  },
  muted: { color: colors.textSecondary, fontSize: typography.metaSize },
  fieldError: { color: colors.statusRed, fontSize: typography.metaSize }
}))

const styles = themedStyleSheet(() => ({
  preview: {
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderSubtle,
    borderRadius: radii.row,
    overflow: 'hidden',
    marginTop: spacing.xs
  },
  choice: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    padding: spacing.sm,
    borderRadius: radii.card,
    backgroundColor: colors.bgRaised,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    marginBottom: spacing.xs
  },
  choiceSelected: { borderColor: colors.statusGreen },
  check: {
    width: 18,
    height: 18,
    borderWidth: 1.5,
    borderColor: colors.textMuted,
    alignItems: 'center',
    justifyContent: 'center'
  },
  checkCircle: { borderRadius: 9 },
  checkSquare: { borderRadius: 4 },
  checkOn: { backgroundColor: colors.statusGreen, borderColor: colors.statusGreen },
  choiceBody: { flex: 1, gap: 2 },
  choiceLabel: { color: colors.textPrimary, fontSize: typography.bodySize, fontWeight: '600' },
  badge: { color: colors.accent, fontSize: typography.metaSize, fontWeight: '600' },
  choiceDescription: { color: colors.textSecondary, fontSize: typography.metaSize },
  input: {
    backgroundColor: colors.bgRaised,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    borderRadius: radii.card,
    color: colors.textPrimary,
    fontSize: TEXT_INPUT_FONT_SIZE,
    padding: spacing.sm,
    minHeight: 44
  },
  inputMultiline: { textAlignVertical: 'top' },
  actions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: spacing.sm,
    marginTop: spacing.sm
  },
  error: { color: colors.statusRed, fontSize: typography.metaSize, marginTop: spacing.xs },
  button: {
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.lg,
    borderRadius: radii.button,
    alignItems: 'center'
  },
  buttonPrimary: { backgroundColor: colors.textPrimary },
  buttonWarning: { backgroundColor: paletteForScheme('dark').statusAmber },
  buttonTextWarning: { color: paletteForScheme('dark').bgBase },
  buttonQuiet: {
    backgroundColor: colors.bgRaised,
    borderWidth: 1,
    borderColor: colors.borderSubtle
  },
  buttonDisabled: { opacity: 0.5 },
  buttonText: { color: colors.textPrimary, fontSize: typography.bodySize, fontWeight: '600' },
  buttonTextPrimary: { color: colors.bgBase, fontWeight: '700' }
}))
