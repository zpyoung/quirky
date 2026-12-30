import { useState, type ReactNode } from 'react'
import { ScrollView, Text, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { Smartphone, Type } from 'lucide-react-native'
import { PickerModal, type PickerOption } from '../components/PickerModal'
import { SettingsNavRow } from '../settings/SettingsNavRow'
import { SettingsScreenHeader } from '../settings/SettingsScreenHeader'
import { colors, spacing } from '../theme/mobile-theme'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import { terminalSettingsScreenStyles as styles } from './terminal-settings-screen-styles'
import { TERMINAL_FONT_FAMILIES, type TerminalFontStyle } from './terminal-display-options'
import {
  MIN_TERMINAL_FONT_POINTS,
  MAX_TERMINAL_FONT_POINTS,
  TERMINAL_BASE_FONT_POINTS
} from './terminal-text-scales'

type RestoreValue = 'indefinite' | '60s' | '5m' | '30m'

const TEXT_SIZE_OPTIONS: PickerOption[] = Array.from(
  { length: MAX_TERMINAL_FONT_POINTS - MIN_TERMINAL_FONT_POINTS + 1 },
  (_, index) => {
    const points = index + MIN_TERMINAL_FONT_POINTS
    return { value: String(points), label: `${points} pt` }
  }
)
const FONT_FAMILY_OPTIONS = TERMINAL_FONT_FAMILIES.map((family) => ({
  value: family,
  label: family
}))
const LINE_SPACING_OPTIONS = [
  { value: 'normal', label: 'Normal', lineHeight: 1 },
  { value: 'relaxed', label: 'Relaxed', lineHeight: 1.15 },
  { value: 'loose', label: 'Loose', lineHeight: 1.3 }
]
const FONT_WEIGHT_OPTIONS = [
  { value: 'light', label: 'Light', weight: 300 },
  { value: 'regular', label: 'Regular', weight: 400 },
  { value: 'medium', label: 'Medium', weight: 500 },
  { value: 'semibold', label: 'Semibold', weight: 600 }
] as const

const AUTO_RESTORE_FIT_OPTIONS: (PickerOption<RestoreValue> & { ms: number | null })[] = [
  { value: 'indefinite', label: 'Keep at phone size (default)', ms: null },
  { value: '60s', label: 'After 1 minute', ms: 60_000 },
  { value: '5m', label: 'After 5 minutes', ms: 5 * 60_000 },
  { value: '30m', label: 'After 30 minutes', ms: 30 * 60_000 }
]

function valueFromMs(ms: number | null | undefined): RestoreValue {
  if (ms == null) {
    return 'indefinite'
  }
  const exact = AUTO_RESTORE_FIT_OPTIONS.find((o) => o.ms === ms)
  if (exact) {
    return exact.value
  }
  // Why: server may return a non-preset ms (custom value, future preset,
  // or server-side clamp). Snap to the closest finite preset so the
  // picker's selected radio agrees with the row sublabel rendered by
  // autoRestoreSummary ("After Xs").
  let closest: (typeof AUTO_RESTORE_FIT_OPTIONS)[number] | null = null
  let bestDelta = Infinity
  for (const opt of AUTO_RESTORE_FIT_OPTIONS) {
    if (opt.ms == null) {
      continue
    }
    const delta = Math.abs(opt.ms - ms)
    if (delta < bestDelta) {
      bestDelta = delta
      closest = opt
    }
  }
  return closest ? closest.value : 'indefinite'
}

function autoRestoreSummary(ms: number | null | undefined): string {
  if (ms === undefined) {
    return '…'
  }
  if (ms === null) {
    return AUTO_RESTORE_FIT_OPTIONS[0]!.label
  }
  const exact = AUTO_RESTORE_FIT_OPTIONS.find((o) => o.ms === ms)
  return exact ? exact.label : `After ${Math.round(ms / 1000)}s`
}

function HostFitRow({
  connected,
  hostName,
  ms,
  onPress
}: {
  connected: boolean
  hostName: string
  ms: number | null | undefined
  onPress: () => void
}): React.JSX.Element {
  useMobileColorScheme()
  return (
    <SettingsNavRow
      icon={<Smartphone size={16} color={colors.textSecondary} />}
      label={hostName}
      value={autoRestoreSummary(ms)}
      onPress={onPress}
      disabled={!connected}
    />
  )
}

export function TerminalSettingsView({
  hosts,
  textScale,
  font,
  saveFontError = false,
  onBack,
  selectTextScale,
  selectFont,
  selectRestoreDelay,
  renderScroll,
  shortcuts
}: {
  hosts: readonly {
    id: string
    name: string
    connected: boolean
    restoreDelayMs: number | null | undefined
  }[]
  textScale: number
  font: TerminalFontStyle
  saveFontError?: boolean
  onBack: () => void
  selectTextScale: (scale: number) => void
  selectFont: (style: TerminalFontStyle) => void
  selectRestoreDelay: (hostId: string, delayMs: number | null) => void
  renderScroll?: (content: ReactNode) => ReactNode
  shortcuts?: ReactNode
}) {
  useMobileColorScheme()
  const insets = useSafeAreaInsets()
  const [pickerHostId, setPickerHostId] = useState<string | null>(null)
  const [fontPicker, setFontPicker] = useState<'size' | 'family' | 'spacing' | 'weight' | null>(
    null
  )
  const points = Math.round(textScale * TERMINAL_BASE_FONT_POINTS)
  const lineSpacing = LINE_SPACING_OPTIONS.find((option) => option.lineHeight === font.lineHeight)
  const fontWeight = FONT_WEIGHT_OPTIONS.find((option) => option.weight === font.weight)
  const pickerHost = hosts.find((host) => host.id === pickerHostId)
  const content = (
    <>
      <Text style={styles.groupHeading}>WHEN YOU LEAVE THE APP</Text>
      <Text style={styles.groupDescription}>
        While you&apos;re using a terminal on your phone, Quirky shrinks it to fit your screen. When
        you close the app or switch away, this controls whether it stays at phone size (so
        interactive CLI tools don&apos;t reflow) or resizes back to your desktop. You can always use
        Restore on the desktop banner to resize manually.
      </Text>

      {hosts.length === 0 ? (
        <View style={[styles.section, styles.sectionTopGap]}>
          <Text style={styles.emptyText}>
            No paired desktops yet. Pair one to control terminal behavior.
          </Text>
        </View>
      ) : (
        <View style={[styles.section, styles.sectionTopGap]}>
          {hosts.map((host, idx) => {
            return (
              <View key={host.id}>
                {idx > 0 && <View style={styles.separator} />}
                <HostFitRow
                  connected={host.connected}
                  hostName={host.name}
                  ms={host.restoreDelayMs}
                  onPress={() => setPickerHostId(host.id)}
                />
              </View>
            )
          })}
        </View>
      )}

      <Text style={[styles.groupHeading, styles.inputGroupGap]}>FONT</Text>
      <Text style={styles.groupDescription}>
        Changes apply to terminals on this device. Pinch in a terminal to change the size.
      </Text>
      <View style={[styles.section, styles.sectionTopGap]}>
        <Text
          style={[
            styles.fontPreview,
            {
              ...(font.family === 'System' ? {} : { fontFamily: font.family }),
              fontSize: points,
              fontWeight: font.weight,
              lineHeight: Math.ceil(points * 1.4 * font.lineHeight)
            }
          ]}
        >
          {'$ git status\nOn branch main'}
        </Text>
        <SettingsNavRow
          icon={<Type size={16} color={colors.textSecondary} />}
          label="Text size"
          value={<>{points} pt</>}
          onPress={() => setFontPicker('size')}
        />
        {(
          [
            ['family', 'Font family', font.family],
            ['spacing', 'Line spacing', lineSpacing?.label],
            ['weight', 'Font weight', fontWeight?.label]
          ] as const
        ).map(([id, label, value]) => (
          <SettingsNavRow key={id} label={label} value={value} onPress={() => setFontPicker(id)} />
        ))}
      </View>
      {saveFontError && (
        <Text style={styles.groupDescription}>Could not save the terminal font.</Text>
      )}

      {shortcuts}
    </>
  )
  return (
    <View style={[styles.container, { paddingTop: insets.top + spacing.sm }]}>
      <SettingsScreenHeader title="Terminal" onBack={onBack} hitSlop={8} />
      {renderScroll ? (
        renderScroll(content)
      ) : (
        <ScrollView
          contentContainerStyle={styles.scrollContent}
          showsVerticalScrollIndicator={false}
        >
          {content}
        </ScrollView>
      )}

      <PickerModal<RestoreValue>
        visible={pickerHost != null}
        title={pickerHost ? `Restore ${pickerHost.name}` : ''}
        options={AUTO_RESTORE_FIT_OPTIONS}
        selected={valueFromMs(pickerHost?.restoreDelayMs)}
        onSelect={(v) => {
          const option = AUTO_RESTORE_FIT_OPTIONS.find((candidate) => candidate.value === v)
          if (pickerHost && option) {
            selectRestoreDelay(pickerHost.id, option.ms)
          }
        }}
        onClose={() => setPickerHostId(null)}
      />

      <PickerModal
        visible={fontPicker === 'size'}
        title="Terminal text size"
        options={TEXT_SIZE_OPTIONS}
        selected={String(points)}
        onSelect={(size) => selectTextScale(Number(size) / TERMINAL_BASE_FONT_POINTS)}
        onClose={() => setFontPicker(null)}
      />
      <PickerModal
        visible={fontPicker === 'family'}
        title="Terminal font family"
        options={FONT_FAMILY_OPTIONS}
        selected={font.family}
        onSelect={(family) => selectFont({ ...font, family })}
        onClose={() => setFontPicker(null)}
      />
      <PickerModal
        visible={fontPicker === 'spacing'}
        title="Terminal line spacing"
        options={LINE_SPACING_OPTIONS}
        selected={lineSpacing?.value ?? 'normal'}
        onSelect={(value) => {
          const option = LINE_SPACING_OPTIONS.find((candidate) => value === candidate.value)
          if (option) {
            selectFont({ ...font, lineHeight: option.lineHeight })
          }
        }}
        onClose={() => setFontPicker(null)}
      />
      <PickerModal
        visible={fontPicker === 'weight'}
        title="Terminal font weight"
        options={[...FONT_WEIGHT_OPTIONS]}
        selected={fontWeight?.value ?? 'regular'}
        onSelect={(value) => {
          const option = FONT_WEIGHT_OPTIONS.find((candidate) => value === candidate.value)
          if (option) {
            selectFont({ ...font, weight: option.weight })
          }
        }}
        onClose={() => setFontPicker(null)}
      />
    </View>
  )
}
