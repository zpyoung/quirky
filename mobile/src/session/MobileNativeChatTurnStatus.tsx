import { useEffect, useState } from 'react'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import {
  describeNativeChatTurnFooter,
  type NativeChatTurnEnding
} from '../../../src/shared/native-chat-turn-layout'
import {
  NATIVE_CHAT_TURN_STATUS_COPY,
  nativeChatElapsedSeconds
} from '../../../src/shared/native-chat-turn-status'
import { useClipboardWriter } from '../platform/clipboard'
import { colors, spacing, typography } from '../theme/mobile-theme'

const COPIED_FEEDBACK_MS = 1_500

/** Seconds tick only while a turn is actually counting, so a settled transcript
 *  holds no timers. */
function useElapsedSeconds(startedAt: number | null, counting: boolean): number {
  // Preserves the pre-stamp epoch for the frame before the turn's startedAt lands.
  const [mountedAt] = useState(() => Date.now())
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!counting) {
      return
    }
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 1_000)
    return () => clearInterval(timer)
  }, [counting])
  return counting ? nativeChatElapsedSeconds(startedAt, mountedAt, now) : 0
}

function CopyAnswerButton({ text }: { text: string }): React.JSX.Element {
  const clipboard = useClipboardWriter()
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) {
      return
    }
    const timer = setTimeout(() => setCopied(false), COPIED_FEEDBACK_MS)
    return () => clearTimeout(timer)
  }, [copied])
  return (
    <Pressable
      style={({ pressed }) => pressed && styles.pressed}
      hitSlop={10}
      accessibilityRole="button"
      onPress={() => {
        // A write the clipboard refuses leaves the label on "Copy" rather than claiming success.
        clipboard.writeText(text).then(
          () => setCopied(true),
          () => setCopied(false)
        )
      }}
    >
      <Text style={styles.label}>
        {copied
          ? NATIVE_CHAT_TURN_STATUS_COPY.copiedAnswer
          : NATIVE_CHAT_TURN_STATUS_COPY.copyAnswer}
      </Text>
    </Pressable>
  )
}

/** The line that closes a turn: "Working · 12s" while it runs, then how it ended, with Copy where
 *  the turn has an answer to take. Not a toggle; the stub above the rail owns the fold. Desktop
 *  parity: `TurnFooter`. */
export function MobileNativeChatTurnStatus({
  startedAt,
  workedSeconds,
  ending,
  copyText
}: {
  startedAt: number | null
  /** The recorded duration of a settled turn; null when the host recorded none. */
  workedSeconds?: number | null
  ending: NativeChatTurnEnding
  /** The answer Copy writes; absent where the ending offers no Copy. */
  copyText?: string
}): React.JSX.Element {
  const counting = ending === 'running' || ending === 'waiting'
  const elapsedSeconds = useElapsedSeconds(startedAt, counting)
  const { key, duration, tone } = describeNativeChatTurnFooter({
    ending,
    seconds: counting ? elapsedSeconds : (workedSeconds ?? null)
  })
  const label = NATIVE_CHAT_TURN_STATUS_COPY[key].replaceAll('{{value0}}', duration ?? '')
  return (
    <View style={styles.gutter}>
      <View style={styles.row}>
        <Text
          style={[
            styles.label,
            tone === 'live' && styles.live,
            tone === 'failure' && styles.failure
          ]}
          numberOfLines={1}
        >
          {label}
        </Text>
        {copyText ? <CopyAnswerButton text={copyText} /> : null}
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  gutter: {
    paddingHorizontal: spacing.lg
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    minHeight: 28,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.borderSubtle
  },
  pressed: {
    opacity: 0.6
  },
  label: {
    color: colors.textMuted,
    fontSize: typography.metaSize
  },
  live: {
    color: colors.statusAmber
  },
  failure: {
    color: colors.statusRed
  }
})
