import { useEffect, useState } from 'react'
import {
  ActivityIndicator,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View
} from 'react-native'
import { X } from 'lucide-react-native'
import { useWindowSafeAreaInsets } from '../layout/side-safe-area'
import { colors, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import { readMobileSkillFile, type MobileSkillFileRead } from './mobile-native-chat-skill-file-read'
import type { MobileNativeChatVisualSource } from './mobile-native-chat-visual-read'

export type MobileNativeChatSkillFileSheetProps = {
  name: string
  path: string
  sourceLabel: string | null
  /** Null where the host cannot be asked, which reads as unreachable. */
  source: MobileNativeChatVisualSource | null
  onClose: () => void
}

const SHEET_MAX_HEIGHT_RATIO = 0.7

export const SKILL_FILE_GONE_TEXT = 'This skill is no longer available'
export const SKILL_FILE_TRUNCATED_TEXT = 'Showing the start of this file.'
const SKILL_FILE_UNREACHABLE_TEXT = "Couldn't read this skill from the host."

/**
 * A skill's SKILL.md, read from the host that owns the chat when the sheet opens. Built on the RN
 * Modal because the chat view's module graph must not reach reanimated.
 */
export function MobileNativeChatSkillFileSheet({
  name,
  path,
  sourceLabel,
  source,
  onClose
}: MobileNativeChatSkillFileSheetProps): React.JSX.Element {
  useMobileColorScheme()
  const insets = useWindowSafeAreaInsets()
  const { height: windowHeight } = useWindowDimensions()
  const [read, setRead] = useState<MobileSkillFileRead | null>(null)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (!source) {
      setRead({ kind: 'unreachable' })
      return
    }
    let stale = false
    setRead(null)
    void readMobileSkillFile(source, path).then((result) => {
      if (!stale) {
        setRead(result)
      }
    })
    return () => {
      stale = true
    }
  }, [source, path, attempt])

  return (
    <Modal visible animationType="slide" transparent onRequestClose={onClose}>
      <View style={styles.anchor}>
        <Pressable
          style={styles.backdrop}
          onPress={onClose}
          accessibilityLabel="Dismiss skill"
          accessibilityRole="button"
        />
        <View
          style={[
            styles.sheet,
            {
              maxHeight: windowHeight * SHEET_MAX_HEIGHT_RATIO,
              paddingBottom: insets.bottom,
              paddingLeft: insets.left,
              paddingRight: insets.right
            }
          ]}
        >
          <View style={styles.header}>
            <View style={styles.headerText}>
              <Text style={styles.title} numberOfLines={1}>
                {name}
              </Text>
              <Text style={styles.path} numberOfLines={1} ellipsizeMode="middle">
                {sourceLabel ? `${sourceLabel} · ${path}` : path}
              </Text>
            </View>
            <Pressable
              onPress={onClose}
              hitSlop={12}
              accessibilityLabel="Close"
              accessibilityRole="button"
              style={styles.close}
            >
              <X size={20} color={colors.textSecondary} />
            </Pressable>
          </View>
          <SkillFileBody read={read} onRetry={() => setAttempt((count) => count + 1)} />
        </View>
      </View>
    </Modal>
  )
}

function SkillFileBody({
  read,
  onRetry
}: {
  read: MobileSkillFileRead | null
  onRetry: () => void
}): React.JSX.Element {
  useMobileColorScheme()
  if (read === null) {
    return (
      <View style={styles.body}>
        <ActivityIndicator color={colors.textSecondary} />
      </View>
    )
  }
  if (read.kind === 'not-found') {
    return <Text style={[styles.body, styles.muted]}>{SKILL_FILE_GONE_TEXT}</Text>
  }
  if (read.kind === 'unreachable') {
    return (
      <View style={styles.body}>
        <Text style={styles.muted}>{SKILL_FILE_UNREACHABLE_TEXT}</Text>
        <Pressable onPress={onRetry} accessibilityRole="button" style={styles.retry}>
          <Text style={styles.retryText}>Try again</Text>
        </Pressable>
      </View>
    )
  }
  return (
    <ScrollView contentContainerStyle={styles.body}>
      {read.truncated ? <Text style={styles.muted}>{SKILL_FILE_TRUNCATED_TEXT}</Text> : null}
      <Text selectable style={styles.content}>
        {read.content}
      </Text>
    </ScrollView>
  )
}

const styles = themedStyleSheet(() => ({
  anchor: { flex: 1, justifyContent: 'flex-end' },
  backdrop: { ...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(0,0,0,0.5)' },
  sheet: {
    backgroundColor: colors.bgBase,
    borderTopLeftRadius: 16,
    borderTopRightRadius: 16,
    overflow: 'hidden'
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.md,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.borderSubtle
  },
  headerText: { flex: 1, minWidth: 0, gap: 2 },
  title: { color: colors.textPrimary, fontSize: typography.titleSize, fontWeight: '700' },
  path: { color: colors.textMuted, fontSize: typography.metaSize },
  close: { padding: spacing.xs },
  body: { padding: spacing.lg, gap: spacing.sm },
  muted: { color: colors.textMuted, fontSize: typography.bodySize },
  content: {
    color: colors.textPrimary,
    fontFamily: typography.monoFamily,
    fontSize: typography.metaSize,
    lineHeight: 17
  },
  retry: { alignSelf: 'flex-start', paddingVertical: spacing.xs },
  retryText: { color: colors.accent, fontSize: typography.bodySize }
}))
