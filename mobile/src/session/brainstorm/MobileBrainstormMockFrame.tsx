import { useMemo, useState } from 'react'
import {
  type GestureResponderEvent,
  type LayoutChangeEvent,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View
} from 'react-native'
import { X } from 'lucide-react-native'
import { useWindowSafeAreaInsets } from '../../layout/side-safe-area'
import { colors, radii, spacing, typography } from '../../theme/mobile-theme'
import { themedStyleSheet } from '../../theme/themed-styles'
import { useMobileColorScheme } from '../../theme/use-mobile-color-scheme'
import {
  BrainstormActionRow,
  BrainstormButton,
  BrainstormTextField,
  brainstormStyles
} from './MobileBrainstormControls'
import {
  buildBrainstormMockDocument,
  clampPercent,
  mockPinId,
  type MockScreen
} from './mobile-brainstorm-mock'
import type { MobileBrainstormResult } from './mobile-brainstorm-operations'

type MockVerdict = 'looks-right' | 'needs-changes' | 'skip'
type Mode = 'interact' | 'comment'

type Props = {
  version: number
  title: string
  html: string
  screens: MockScreen[]
  onClose: () => void
  onComment: (blockId: string, text: string) => Promise<MobileBrainstormResult>
  onVerdict: (
    verdict: MockVerdict,
    comment: string | undefined,
    visited: string[]
  ) => Promise<MobileBrainstormResult>
}

type Pin = { xPct: number; yPct: number }

const HOLD_TO_PIN_MS = 350

/**
 * The mock review on the phone: the page's policy blocks the mock's scripts, so the screen and
 * state strips pick what the frame shows with CSS, in Interact mode the mock is for looking at
 * (its buttons respond on desktop), and in Comment mode a touch-and-hold pins a comment to that
 * point of the frame. Pins are positions on the frame, so the screen and state they name are the
 * ones picked in the strips above it.
 */
export function MobileBrainstormMockFrame({
  version,
  title,
  html,
  screens,
  onClose,
  onComment,
  onVerdict
}: Props): React.JSX.Element {
  useMobileColorScheme()
  const insets = useWindowSafeAreaInsets()
  const [mode, setMode] = useState<Mode>('interact')
  const [screenId, setScreenId] = useState<string | null>(screens[0]?.id ?? null)
  const [stateId, setStateId] = useState<string | null>(null)
  const [visited, setVisited] = useState<ReadonlySet<string>>(
    () => new Set(screens[0] ? [screens[0].id] : [])
  )
  const [size, setSize] = useState({ width: 0, height: 0 })
  const [pending, setPending] = useState<Pin | null>(null)
  const [pinText, setPinText] = useState('')
  const [pinned, setPinned] = useState<Pin[]>([])
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const screen = screens.find((each) => each.id === screenId)
  const shownState = stateId ?? screen?.states[0] ?? null
  const state = shownState ?? 'default'
  const mockDocument = useMemo(
    () => buildBrainstormMockDocument({ html, screenId, stateId: shownState }),
    [html, screenId, shownState]
  )

  const openScreen = (next: MockScreen) => {
    setScreenId(next.id)
    setStateId(null)
    setPending(null)
    setVisited((previous) => new Set(previous).add(next.id))
  }

  const startPin = (event: GestureResponderEvent) => {
    const { locationX, locationY } = event.nativeEvent
    setError(null)
    setPending({
      xPct: clampPercent(locationX, size.width),
      yPct: clampPercent(locationY, size.height)
    })
  }

  const sendPin = async () => {
    const text = pinText.trim()
    const blockId =
      pending && screenId ? mockPinId({ version, screen: screenId, state, ...pending }) : null
    if (!pending || !blockId || text === '') {
      setError(blockId ? 'Write a comment first.' : 'Pick a screen before pinning.')
      return
    }
    setBusy(true)
    const result = await onComment(blockId, text)
    setBusy(false)
    if (result.ok) {
      setPinned((previous) => [...previous, pending])
      setPending(null)
      setPinText('')
      setError(null)
    } else {
      setError(result.message)
    }
  }

  const sendVerdict = async (verdict: MockVerdict) => {
    setBusy(true)
    const comment = note.trim()
    const result = await onVerdict(verdict, comment === '' ? undefined : comment, [...visited])
    setBusy(false)
    if (result.ok) {
      onClose()
    } else {
      setError(result.message)
    }
  }

  const onFrameLayout = (event: LayoutChangeEvent) => setSize(event.nativeEvent.layout)

  return (
    <Modal visible animationType="slide" presentationStyle="fullScreen" onRequestClose={onClose}>
      <View
        style={[
          styles.sheet,
          {
            paddingTop: insets.top,
            paddingRight: insets.right,
            paddingBottom: insets.bottom,
            paddingLeft: insets.left
          }
        ]}
      >
        <View style={styles.header}>
          <Text style={styles.title} numberOfLines={1}>
            {title}
          </Text>
          <View style={styles.modes}>
            {(['interact', 'comment'] as const).map((each) => (
              <Pressable
                key={each}
                onPress={() => setMode(each)}
                accessibilityRole="button"
                accessibilityState={{ selected: mode === each }}
                style={[styles.mode, mode === each && styles.modeOn]}
              >
                <Text style={[styles.modeText, mode === each && styles.modeTextOn]}>
                  {each === 'interact' ? 'Interact' : 'Comment'}
                </Text>
              </Pressable>
            ))}
          </View>
          <Pressable
            onPress={onClose}
            accessibilityRole="button"
            accessibilityLabel="Close"
            hitSlop={8}
            style={styles.close}
          >
            <X size={18} color={colors.textSecondary} strokeWidth={2.2} />
          </Pressable>
        </View>
        {screens.length > 0 ? (
          <ScrollView horizontal style={styles.strip} showsHorizontalScrollIndicator={false}>
            {screens.map((each) => (
              <Pressable
                key={each.id}
                onPress={() => openScreen(each)}
                accessibilityRole="button"
                style={[styles.chip, each.id === screenId && styles.chipOn]}
              >
                <Text style={styles.chipText}>
                  {visited.has(each.id) ? `${each.title}  ·  seen` : each.title}
                </Text>
              </Pressable>
            ))}
          </ScrollView>
        ) : null}
        {screen && screen.states.length > 1 ? (
          <ScrollView horizontal style={styles.strip} showsHorizontalScrollIndicator={false}>
            {screen.states.map((each) => (
              <Pressable
                key={each}
                onPress={() => setStateId(each)}
                accessibilityRole="button"
                style={[styles.chip, each === state && styles.chipOn]}
              >
                <Text style={styles.chipText}>{each}</Text>
              </Pressable>
            ))}
          </ScrollView>
        ) : null}
        {mode === 'interact' ? (
          <Text style={[brainstormStyles.muted, styles.hint]}>
            Buttons inside the mock respond on desktop.
          </Text>
        ) : null}
        <View style={styles.frame} onLayout={onFrameLayout}>
          <iframe
            key={screenId ?? 'mock'}
            title={title}
            sandbox="allow-scripts"
            srcDoc={mockDocument}
            referrerPolicy="no-referrer"
            style={IFRAME_STYLE}
          />
          {mode === 'comment' ? (
            <Pressable
              style={styles.capture}
              delayLongPress={HOLD_TO_PIN_MS}
              onLongPress={startPin}
              accessibilityLabel="Touch and hold to pin a comment"
            />
          ) : null}
          {[...pinned, ...(pending ? [pending] : [])].map((pin) => (
            <View
              key={`${pin.xPct}:${pin.yPct}`}
              pointerEvents="none"
              style={[styles.marker, { left: `${pin.xPct}%`, top: `${pin.yPct}%` }]}
            />
          ))}
        </View>
        {mode === 'comment' && !pending ? (
          <Text style={[brainstormStyles.muted, styles.hint]}>
            Touch and hold the mock to pin a comment.
            {pinned.length > 0 ? `  ${pinned.length} pinned.` : ''}
          </Text>
        ) : null}
        {pending ? (
          <View style={styles.bar}>
            <BrainstormTextField
              value={pinText}
              onChangeText={setPinText}
              placeholder="Comment on this spot"
              disabled={busy}
            />
            <BrainstormActionRow error={error}>
              <BrainstormButton label="Cancel" onPress={() => setPending(null)} disabled={busy} />
              <BrainstormButton
                label="Pin"
                onPress={() => void sendPin()}
                disabled={busy}
                primary
              />
            </BrainstormActionRow>
          </View>
        ) : (
          <View style={styles.bar}>
            <BrainstormTextField
              value={note}
              onChangeText={setNote}
              placeholder="Note with your verdict (optional)"
              disabled={busy}
              multiline={false}
            />
            <BrainstormActionRow error={error}>
              <BrainstormButton
                label="Skip"
                onPress={() => void sendVerdict('skip')}
                disabled={busy}
              />
              <BrainstormButton
                label="Needs changes"
                onPress={() => void sendVerdict('needs-changes')}
                disabled={busy}
              />
              <BrainstormButton
                label="Looks right"
                onPress={() => void sendVerdict('looks-right')}
                disabled={busy}
                primary
              />
            </BrainstormActionRow>
          </View>
        )}
      </View>
    </Modal>
  )
}

/** A DOM style, not a `StyleSheet` entry: this element is an `iframe` and not a react-native view. */
const IFRAME_STYLE = {
  border: 'none',
  width: '100%',
  height: '100%',
  backgroundColor: 'transparent'
} as const

const styles = themedStyleSheet(() => ({
  sheet: { flex: 1, backgroundColor: colors.bgBase },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.borderSubtle
  },
  title: { flex: 1, color: colors.textPrimary, fontSize: typography.bodySize, fontWeight: '600' },
  modes: {
    flexDirection: 'row',
    borderRadius: radii.button,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    overflow: 'hidden'
  },
  mode: { paddingVertical: spacing.xs, paddingHorizontal: spacing.sm },
  modeOn: { backgroundColor: colors.bgRaised },
  modeText: { color: colors.textMuted, fontSize: typography.metaSize, fontWeight: '600' },
  modeTextOn: { color: colors.textPrimary },
  close: { padding: spacing.xs },
  strip: { flexGrow: 0, paddingHorizontal: spacing.sm, paddingVertical: spacing.xs },
  chip: {
    paddingVertical: spacing.xs,
    paddingHorizontal: spacing.sm,
    marginRight: spacing.xs,
    borderRadius: radii.button,
    backgroundColor: colors.bgPanel,
    borderWidth: 1,
    borderColor: colors.borderSubtle
  },
  chipOn: { borderColor: colors.accent },
  chipText: { color: colors.textPrimary, fontSize: typography.metaSize },
  frame: { flex: 1, backgroundColor: colors.bgPanel },
  capture: { ...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(95, 208, 214, 0.06)' },
  marker: {
    position: 'absolute',
    width: 14,
    height: 14,
    marginLeft: -7,
    marginTop: -7,
    borderRadius: 7,
    backgroundColor: colors.accent,
    borderWidth: 2,
    borderColor: colors.bgBase
  },
  hint: { paddingHorizontal: spacing.md, paddingTop: spacing.xs },
  bar: {
    padding: spacing.md,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.borderSubtle,
    backgroundColor: colors.bgPanel
  }
}))
