import { useCallback, useEffect, useMemo, useState } from 'react'
import { View, Text, Pressable } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { GestureHandlerRootView } from 'react-native-gesture-handler'
import Animated, {
  useAnimatedRef,
  useAnimatedScrollHandler,
  useSharedValue
} from 'react-native-reanimated'
import { useRouter } from 'expo-router'
import { ChevronLeft, ChevronRight, Smartphone, Type } from 'lucide-react-native'
import { colors, spacing } from '../src/theme/mobile-theme'
import { useMobileColorScheme } from '../src/theme/use-mobile-color-scheme'
import { loadHosts } from '../src/transport/host-store'
import type { HostProfile } from '../src/transport/types'
import { useFocusedSettingsHostClients } from '../src/transport/settings-host-client-connections'
import type { RpcClient } from '../src/transport/rpc-client'
import { PickerModal, type PickerOption } from '../src/components/PickerModal'
import { TerminalShortcutSettings } from '../src/components/TerminalShortcutSettings'
import { setTerminalAutoRestoreFitMsForHost } from '../src/terminal/terminal-auto-restore-fit-state'
import { terminalSettingsScreenStyles as styles } from '../src/terminal/terminal-settings-screen-styles'
import { setTerminalSettingsScrollEnabled } from '../src/terminal/terminal-settings-scroll-lock'
import { useTerminalTextScaleSetting } from '../src/terminal/use-terminal-text-scale-setting'
import {
  TERMINAL_FONT_FAMILIES,
  type TerminalFontStyle
} from '../src/terminal/terminal-display-options'
import { useTerminalFontStyle } from '../src/terminal/use-terminal-font-style'
import {
  MIN_TERMINAL_FONT_POINTS,
  MAX_TERMINAL_FONT_POINTS,
  TERMINAL_BASE_FONT_POINTS
} from '../src/terminal/terminal-text-scales'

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
  client,
  hostName,
  ms,
  onPress
}: {
  client: RpcClient | null
  hostName: string
  ms: number | null | undefined
  onPress: () => void
}): React.JSX.Element {
  useMobileColorScheme()
  return (
    <Pressable
      style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}
      onPress={onPress}
      disabled={!client}
    >
      <Smartphone size={16} color={colors.textSecondary} />
      <View style={styles.rowContent}>
        <Text style={styles.rowLabel}>{hostName}</Text>
        <Text style={styles.rowSublabel}>{autoRestoreSummary(ms)}</Text>
      </View>
      <ChevronRight size={16} color={colors.textMuted} />
    </Pressable>
  )
}

export default function TerminalSettingsScreen() {
  useMobileColorScheme()
  const router = useRouter()
  const insets = useSafeAreaInsets()
  const [hosts, setHosts] = useState<HostProfile[]>([])
  useEffect(() => {
    void loadHosts().then(setHosts)
  }, [])
  const hostIds = useMemo(() => hosts.map((h) => h.id), [hosts])
  const { clients: hostClients } = useFocusedSettingsHostClients(hostIds)
  const hostClientsById = useMemo(
    () => new Map(hostClients.map((entry) => [entry.hostId, entry.client])),
    [hostClients]
  )

  // Why: per-host current value, lazily fetched. We keep state at the
  // screen level rather than per-row so the picker can render at root
  // level — embedding PickerModal inside a row clipped its BottomDrawer
  // absoluteFill backdrop to the ScrollView content frame and made the
  // drawer appear cut-off.
  const [hostMs, setHostMs] = useState<Record<string, number | null | undefined>>({})
  const [pickerHostId, setPickerHostId] = useState<string | null>(null)

  const [textScale, selectTextScale] = useTerminalTextScaleSetting()
  const [fontPicker, setFontPicker] = useState<'size' | 'family' | 'spacing' | 'weight' | null>(
    null
  )
  const [saveFontError, setSaveFontError] = useState(false)
  const { style: font, save: saveFontStyle } = useTerminalFontStyle()
  const points = Math.round(textScale * TERMINAL_BASE_FONT_POINTS)
  const lineSpacing = LINE_SPACING_OPTIONS.find((option) => option.lineHeight === font.lineHeight)
  const fontWeight = FONT_WEIGHT_OPTIONS.find((option) => option.weight === font.weight)
  const selectFont = (next: TerminalFontStyle) => {
    setSaveFontError(false)
    void saveFontStyle(next).catch(() => setSaveFontError(true))
  }

  useEffect(() => {
    let cancelled = false
    for (const host of hosts) {
      const client = hostClientsById.get(host.id) ?? null
      if (!client) {
        continue
      }
      void client
        .sendRequest('terminal.getAutoRestoreFit')
        .then((resp) => {
          if (cancelled) {
            return
          }
          const value = (resp as { ms?: number | null } | null)?.ms
          // Why: reconnect/status ticks can replay the same value; preserving
          // object identity avoids rerendering every settings row again.
          setHostMs((prev) => setTerminalAutoRestoreFitMsForHost(prev, host.id, value))
        })
        .catch(() => {
          if (!cancelled) {
            setHostMs((prev) => setTerminalAutoRestoreFitMsForHost(prev, host.id, null))
          }
        })
    }
    return () => {
      cancelled = true
    }
  }, [hosts, hostClientsById])

  async function selectValue(hostId: string, value: RestoreValue) {
    const client = hostClientsById.get(hostId) ?? null
    if (!client) {
      return
    }
    const opt = AUTO_RESTORE_FIT_OPTIONS.find((o) => o.value === value)
    if (!opt) {
      return
    }
    setHostMs((prev) => setTerminalAutoRestoreFitMsForHost(prev, hostId, opt.ms))
    try {
      const resp = (await client.sendRequest('terminal.setAutoRestoreFit', {
        ms: opt.ms
      })) as { ms?: number | null } | null
      setHostMs((prev) => setTerminalAutoRestoreFitMsForHost(prev, hostId, resp?.ms))
    } catch {
      try {
        const resp = (await client.sendRequest('terminal.getAutoRestoreFit')) as {
          ms?: number | null
        } | null
        setHostMs((prev) => setTerminalAutoRestoreFitMsForHost(prev, hostId, resp?.ms))
      } catch {
        // give up silently — the next mount retries
      }
    }
  }

  const pickerHost = pickerHostId ? hosts.find((h) => h.id === pickerHostId) : null

  const scrollRef = useAnimatedRef<Animated.ScrollView>()
  const scrollOffsetY = useSharedValue(0)
  const scrollContentHeight = useSharedValue(0)
  const scrollHandler = useAnimatedScrollHandler((event) => {
    scrollOffsetY.value = event.contentOffset.y
  })
  // Why: imperative toggle instead of state — a re-render while a drag gesture
  // is active would rebuild the row gestures and could cancel the drag.
  const setScrollEnabled = useCallback(
    (enabled: boolean) => {
      setTerminalSettingsScrollEnabled(scrollRef, enabled)
    },
    [scrollRef]
  )
  const handleDragActiveChange = useCallback(
    (active: boolean) => setScrollEnabled(!active),
    [setScrollEnabled]
  )

  return (
    <GestureHandlerRootView style={[styles.container, { paddingTop: insets.top + spacing.sm }]}>
      <View style={styles.topRow}>
        <Pressable
          style={styles.backButton}
          onPress={() => router.back()}
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel="Back"
        >
          <ChevronLeft size={22} color={colors.textSecondary} />
        </Pressable>
        <Text style={styles.heading}>Terminal</Text>
      </View>

      <Animated.ScrollView
        ref={scrollRef}
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
        onScroll={scrollHandler}
        scrollEventThrottle={16}
        onContentSizeChange={(_width, height) => {
          scrollContentHeight.value = height
        }}
      >
        <Text style={styles.groupHeading}>WHEN YOU LEAVE THE APP</Text>
        <Text style={styles.groupDescription}>
          While you&apos;re using a terminal on your phone, Quirky shrinks it to fit your screen.
          When you close the app or switch away, this controls whether it stays at phone size (so
          interactive CLI tools don&apos;t reflow) or resizes back to your desktop. You can always
          use Restore on the desktop banner to resize manually.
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
              const client = hostClientsById.get(host.id) ?? null
              return (
                <View key={host.id}>
                  {idx > 0 && <View style={styles.separator} />}
                  <HostFitRow
                    client={client}
                    hostName={host.name}
                    ms={hostMs[host.id]}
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
          <Pressable
            style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}
            onPress={() => setFontPicker('size')}
          >
            <Type size={16} color={colors.textSecondary} />
            <View style={styles.rowContent}>
              <Text style={styles.rowLabel}>Text size</Text>
              <Text style={styles.rowSublabel}>{points} pt</Text>
            </View>
            <ChevronRight size={16} color={colors.textMuted} />
          </Pressable>
          {(
            [
              ['family', 'Font family', font.family],
              ['spacing', 'Line spacing', lineSpacing?.label],
              ['weight', 'Font weight', fontWeight?.label]
            ] as const
          ).map(([id, label, value]) => (
            <Pressable
              key={id}
              style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}
              onPress={() => setFontPicker(id)}
            >
              <View style={styles.rowContent}>
                <Text style={styles.rowLabel}>{label}</Text>
                <Text style={styles.rowSublabel}>{value}</Text>
              </View>
              <ChevronRight size={16} color={colors.textMuted} />
            </Pressable>
          ))}
        </View>
        {saveFontError && (
          <Text style={styles.groupDescription}>Could not save the terminal font.</Text>
        )}

        <TerminalShortcutSettings
          scrollRef={scrollRef}
          scrollOffsetY={scrollOffsetY}
          scrollContentHeight={scrollContentHeight}
          onDragActiveChange={handleDragActiveChange}
        />
      </Animated.ScrollView>

      <PickerModal<RestoreValue>
        visible={pickerHost != null}
        title={pickerHost ? `Restore ${pickerHost.name}` : ''}
        options={AUTO_RESTORE_FIT_OPTIONS}
        selected={valueFromMs(pickerHost ? hostMs[pickerHost.id] : null)}
        onSelect={(v) => {
          if (pickerHost) {
            void selectValue(pickerHost.id, v)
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
    </GestureHandlerRootView>
  )
}
