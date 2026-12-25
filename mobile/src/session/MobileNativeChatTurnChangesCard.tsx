import { Pressable, Text, View } from 'react-native'
import type { TurnChangesFile } from '../../../src/shared/agent-session-journal-v1-items'
import { AGENT_SESSION_TURN_UNDO_RUNTIME_CAPABILITY } from '../../../src/shared/agent-session-runtime-capabilities'
import { turnUndoRows, type TurnUndoRow } from '../../../src/shared/turn-undo-card'
import { listsTurnFiles } from '../../../src/shared/turn-changes-review'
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
import { MobileNativeChatTurnBehavior } from './MobileNativeChatTurnBehavior'
import type { MobileTurnChanges } from './mobile-native-chat-turn-changes'
import {
  mobileUndoBusyWords,
  mobileUndoneWords,
  mobileUndoReason
} from './turn-undo/mobile-turn-undo-wording'
import { MobileTurnUndoConfirm } from './turn-undo/MobileTurnUndoConfirm'
import { useMobileTurnUndo, type MobileTurnUndo } from './turn-undo/use-mobile-turn-undo'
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

function FileRow({
  file,
  change,
  detail,
  fontScale
}: {
  file: TurnChangesFile
  change: { shown: string; spoken: string }
  detail?: string | undefined
  fontScale: number
}): React.JSX.Element {
  const note = [styles.note, scaledType(typography.metaSize, fontScale)]
  return (
    <View
      style={styles.file}
      accessible
      accessibilityLabel={[file.path, change.spoken, detail].filter(Boolean).join(', ')}
    >
      <Text
        selectable={INLINE_TEXT_SELECTION}
        style={[styles.path, scaledType(typography.metaSize, fontScale)]}
      >
        {file.path}
      </Text>
      {change.shown ? <Text style={note}>{change.shown}</Text> : null}
      {detail ? <Text style={[note, styles.detail]}>{detail}</Text> : null}
    </View>
  )
}

/** Pi's own edits in the turn, with the one Undo for all of them. */
function EditedByPi({
  rows,
  shownCount,
  isOpen,
  undo,
  reverted,
  fontScale
}: {
  rows: readonly TurnUndoRow[]
  shownCount: number
  isOpen: boolean
  undo: MobileTurnUndo
  reverted: ReadonlySet<string>
  fontScale: number
}): React.JSX.Element {
  const t = useMobileTranslation()
  const isBusy = undo.step.at === 'checking' || undo.step.at === 'undoing'
  const isDisabled = isBusy || !undo.isOnline || undo.isWorking
  const undone = rows.filter(({ state }) => state === 'undone').length
  const note = [styles.note, scaledType(typography.metaSize, fontScale)]
  return (
    <>
      <View style={styles.headingRow}>
        <Text
          accessibilityRole="header"
          style={[styles.heading, styles.headingText, scaledType(typography.bodySize, fontScale)]}
        >
          {t('session.turnUndo.byPi', 'Edited by Pi')}
        </Text>
        {isOpen ? (
          <Pressable
            style={({ pressed }) => [styles.undo, (pressed || isDisabled) && styles.pressed]}
            onPress={() => undo.start()}
            disabled={isDisabled}
            accessibilityRole="button"
            accessibilityState={{ disabled: isDisabled, busy: isBusy }}
          >
            <Text style={[styles.showAllText, scaledType(typography.bodySize, fontScale)]}>
              {t('session.turnUndo.undo', 'Undo')}
            </Text>
          </Pressable>
        ) : null}
      </View>
      {rows.slice(0, shownCount).map(({ file, state, reason }) => {
        const undoneWord = t('session.turnUndo.fileUndone', 'undone')
        return (
          <FileRow
            key={file.path}
            file={file}
            change={
              state === 'undone'
                ? { shown: undoneWord, spoken: undoneWord }
                : fileChange(file, reverted.has(file.path), t)
            }
            detail={
              state === 'left-alone'
                ? `${t('session.turnUndo.notUndone', 'Not undone.')} ${mobileUndoReason(reason, t)}`
                : undefined
            }
            fontScale={fontScale}
          />
        )
      })}
      {undone > 0 ? <Text style={note}>{mobileUndoneWords(undone, rows.length, t)}</Text> : null}
      {isOpen && !undo.isOnline ? (
        <Text style={note}>
          {t(
            'session.turnUndo.offline',
            'Your Mac is offline. Undo is available when it reconnects.'
          )}
        </Text>
      ) : null}
      {isOpen && undo.isOnline && undo.isWorking ? (
        <Text style={note}>{mobileUndoBusyWords(t)}</Text>
      ) : null}
      <MobileTurnUndoConfirm undo={undo} />
    </>
  )
}

/** What a turn changed, for a turn the desktop can review. The phone shows it, and can undo all of
 *  Pi's own edits where the computer offers that. */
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
  const { turnId, files, review } = changes
  const undo = useMobileTurnUndo(turnId)
  const reverted = new Set(review.reverted)
  const split =
    review.undo &&
    review.viewOnly !== 'expired' &&
    gates?.hostCapabilities.includes(AGENT_SESSION_TURN_UNDO_RUNTIME_CAPABILITY)
      ? turnUndoRows(files, review.undo, reverted)
      : null
  // With nothing of Pi's to list apart, the card stays one list.
  const sections = split && split.pi.length > 0 ? split : null
  const others = split?.others ?? files.map((file) => ({ file, reason: undefined }))
  const shownCount = showsAll ? Infinity : FILES_SHOWN_FIRST
  const hidesSome = Math.max(others.length, sections?.pi.length ?? 0) > shownCount
  const waitOver = useChecklistWaitOver(changes.endedAt)
  const checksHost = gates?.statusReadable
    ? gates.hostCapabilities.includes(AGENT_SESSION_CHECKLIST_CAPABILITY)
    : null
  const note = [styles.note, scaledType(typography.metaSize, fontScale)]
  return (
    <View style={styles.card}>
      {sections ? (
        <EditedByPi
          rows={sections.pi}
          shownCount={shownCount}
          isOpen={sections.isOpen}
          undo={undo}
          reverted={reverted}
          fontScale={fontScale}
        />
      ) : null}
      {!sections || others.length > 0 ? (
        <Text
          accessibilityRole="header"
          style={[styles.heading, scaledType(typography.bodySize, fontScale)]}
        >
          {t('session.turnChanges.heading', 'Changed during this turn')}
        </Text>
      ) : null}
      {others.slice(0, shownCount).map(({ file, reason }) => (
        <FileRow
          key={file.path}
          file={file}
          change={fileChange(file, reverted.has(file.path), t)}
          detail={reason ? mobileUndoReason(reason, t) : undefined}
          fontScale={fontScale}
        />
      ))}
      {hidesSome ? (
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
      {listsTurnFiles(changes) && review.viewOnly !== 'expired' ? (
        <MobileNativeChatTurnBehavior
          changes={changes}
          disclosureKey={`${disclosureKey}:behavior`}
          fontScale={fontScale}
        />
      ) : null}
      {split && !sections ? (
        <Text style={note}>
          {t('session.turnUndo.notAvailable', "Undo isn't available for this turn.")}
        </Text>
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
      ) : others.length > 0 ? (
        <Text style={note}>
          {t('session.turnChanges.reviewOnMac', 'Review these on your Mac.')}
        </Text>
      ) : null}
      {files.length > 0 && checksHost === false ? (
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
  headingRow: { flexDirection: 'row', alignItems: 'center', columnGap: spacing.sm },
  headingText: { flexGrow: 1, flexShrink: 1 },
  detail: { flexBasis: '100%' },
  undo: { minHeight: 44, minWidth: 44, justifyContent: 'center', alignItems: 'flex-end' },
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
