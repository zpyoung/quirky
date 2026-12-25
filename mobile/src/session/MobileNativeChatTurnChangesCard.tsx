import { Pressable, Text, View } from 'react-native'
import type { TurnChangesFile } from '../../../src/shared/agent-session-journal-v1-items'
import { AGENT_SESSION_CHECKLIST_CAPABILITY } from '../../../src/shared/verification-checklist'
import { useOptionalHostProtocolGates } from '../components/host-protocol-gates-context'
import { INLINE_TEXT_SELECTION } from '../components/inline-text-selection'
import type { Translate } from '../i18n/mobile-i18n'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { colors, radii, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import { useMobileNativeChatDisclosure } from './mobile-native-chat-disclosure-store'
import { scaledType } from './mobile-native-chat-message-styles'
import type { MobileTurnChanges } from './mobile-native-chat-turn-changes'
import { useChecklistWaitOver } from './use-checklist-wait-over'

const FILES_SHOWN_FIRST = 4

/** What a file's row says happened to it, as drawn and as a screen reader says it. */
function fileChange(
  file: TurnChangesFile,
  reverted: boolean,
  t: Translate
): { shown: string; spoken: string } {
  const same = (text: string) => ({ shown: text, spoken: text })
  if (reverted) {
    return same(t('session.turnChanges.reverted', 'reverted'))
  }
  switch (file.status) {
    case 'added':
      return same(t('session.turnChanges.newFile', 'new file'))
    case 'deleted':
      return same(t('session.turnChanges.deleted', 'deleted'))
    case 'renamed':
      return same(t('session.turnChanges.renamed', 'renamed'))
    case 'modified': {
      const { added, removed } = file
      // a binary file carries no counts
      return added === undefined || removed === undefined
        ? same('')
        : {
            shown: `+${added} -${removed}`,
            spoken: t('session.turnChanges.counts', '{{added}} lines added, {{removed}} removed', {
              added,
              removed
            })
          }
    }
  }
}

/** What a turn changed, for a turn the desktop can review. The phone only shows it. */
export function MobileNativeChatTurnChangesCard({
  changes,
  disclosureKey,
  fontScale = 1
}: {
  changes: MobileTurnChanges
  /** Identity the shown-all state is remembered under while the row is unmounted. */
  disclosureKey: string
  fontScale?: number
}): React.JSX.Element {
  useMobileColorScheme()
  const t = useMobileTranslation()
  const gates = useOptionalHostProtocolGates()
  const [showsAll, setShowsAll] = useMobileNativeChatDisclosure(disclosureKey, false)
  const { files, review } = changes
  const shown = showsAll ? files : files.slice(0, FILES_SHOWN_FIRST)
  const waitOver = useChecklistWaitOver(changes.endedAt)
  const checksHost = gates?.statusReadable
    ? gates.hostCapabilities.includes(AGENT_SESSION_CHECKLIST_CAPABILITY)
    : null
  const reverted = new Set(review.reverted)
  const note = [styles.note, scaledType(typography.metaSize, fontScale)]
  return (
    <View style={styles.card}>
      <Text
        accessibilityRole="header"
        style={[styles.heading, scaledType(typography.bodySize, fontScale)]}
      >
        {t('session.turnChanges.heading', 'Changed during this turn')}
      </Text>
      {shown.map((file) => {
        const change = fileChange(file, reverted.has(file.path), t)
        return (
          <View
            key={file.path}
            style={styles.file}
            accessible
            accessibilityLabel={[file.path, change.spoken].filter(Boolean).join(', ')}
          >
            <Text
              selectable={INLINE_TEXT_SELECTION}
              style={[styles.path, scaledType(typography.metaSize, fontScale)]}
            >
              {file.path}
            </Text>
            {change.shown ? <Text style={note}>{change.shown}</Text> : null}
          </View>
        )
      })}
      {shown.length < files.length ? (
        <Pressable
          style={({ pressed }) => [styles.showAll, pressed && styles.pressed]}
          onPress={() => setShowsAll(true)}
          accessibilityRole="button"
          accessibilityLabel={t('session.turnChanges.showAllFiles', 'Show all {{count}} files', {
            count: files.length
          })}
        >
          <Text style={[styles.showAllText, scaledType(typography.bodySize, fontScale)]}>
            {t('session.turnChanges.showAll', 'Show all {{count}}', { count: files.length })}
          </Text>
        </Pressable>
      ) : null}
      {review.viewOnly === 'not-git' && review.commandRan ? (
        <Text style={note}>
          {t('session.turnChanges.commandUnlisted', "Quirky can't list what the command changed.")}
        </Text>
      ) : null}
      {review.viewOnly === 'expired' ? (
        <Text style={note}>
          {t(
            'session.turnChanges.gone',
            'These changes are no longer available. Quirky keeps them for a limited time.'
          )}
        </Text>
      ) : files.length > 0 ? (
        <Text style={note}>
          {t('session.turnChanges.reviewOnMac', 'Review these on your Mac.')}
        </Text>
      ) : null}
      {checksHost === false ? (
        <Text style={note}>
          {t(
            'session.checks.olderHost',
            'This host’s Quirky is older and can’t check these changes.'
          )}
        </Text>
      ) : checksHost && changes.unchecked && waitOver ? (
        <Text style={note}>
          {t(
            'session.checks.noChecks',
            'No verdict: Quirky hasn’t judged these changes. It judges a turn when the folder lists checks under checks: in quirky.yaml.'
          )}
        </Text>
      ) : null}
    </View>
  )
}

const styles = themedStyleSheet(() => ({
  card: {
    gap: spacing.sm,
    padding: spacing.md,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    borderRadius: radii.card,
    backgroundColor: colors.bgPanel
  },
  heading: { color: colors.textPrimary, fontWeight: '600' },
  // Wraps, so large text moves the counts under the path instead of squeezing it.
  file: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: spacing.sm },
  path: {
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: 160,
    color: colors.textPrimary,
    fontFamily: typography.monoFamily
  },
  note: { color: colors.textMuted },
  showAll: { minHeight: 44, justifyContent: 'center', alignSelf: 'flex-start', minWidth: 44 },
  showAllText: { color: colors.textSecondary, fontWeight: '600' },
  pressed: { opacity: 0.6 }
}))
