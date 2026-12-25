import { useState } from 'react'
import { Pressable, Text, TextInput, View } from 'react-native'
import {
  FRESH_START_NOTE_LIMIT,
  isLongFreshStartItem,
  type FreshStartItem
} from '../../../../src/shared/fresh-start'
import type {
  FreshStartFlow,
  FreshStartStep,
  ShownFreshStart
} from '../../../../src/shared/fresh-start-flow'
import { BottomDrawer } from '../../components/BottomDrawer'
import { ConfirmContent } from '../../components/ConfirmModal'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { colors, radii, spacing, typography } from '../../theme/mobile-theme'
import { themedStyleSheet } from '../../theme/themed-styles'
import { useMobileColorScheme } from '../../theme/use-mobile-color-scheme'
import {
  mobileFreshStartEndingLimit,
  mobileFreshStartItemLabel,
  mobileFreshStartLeft,
  mobileFreshStartStanding,
  mobileFreshStartStop,
  mobileStartFreshWords
} from './mobile-fresh-start-words'

function KeptItem({ item }: { item: FreshStartItem }): React.JSX.Element {
  const t = useMobileTranslation()
  const [expanded, setExpanded] = useState(false)
  const isLong = isLongFreshStartItem(item)
  const standing = mobileFreshStartStanding(item.standing, t)
  const label = mobileFreshStartItemLabel(item, t)
  return (
    <View testID={`fresh-start-${item.kind}`}>
      <Text style={styles.label}>{standing ? `${label} · ${standing}` : label}</Text>
      <Text style={styles.text} numberOfLines={isLong && !expanded ? 3 : undefined}>
        {item.text}
      </Text>
      {isLong ? (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded }}
          hitSlop={spacing.sm}
          onPress={() => setExpanded(!expanded)}
        >
          <Text style={styles.label}>
            {expanded
              ? t('session.freshStart.showLess', 'Show less')
              : t('session.freshStart.showMore', 'Show more')}
          </Text>
        </Pressable>
      ) : null}
    </View>
  )
}

function Preview({
  preview,
  isStarting,
  flow
}: {
  preview: ShownFreshStart
  isStarting: boolean
  flow: Pick<FreshStartFlow, 'confirm'>
}): React.JSX.Element {
  useMobileColorScheme()
  const t = useMobileTranslation()
  const [note, setNote] = useState('')
  const { kept, left, endingLimits, corrections, isWorking } = preview
  const noteLabel = t('session.freshStart.note', 'Note for the new agent (optional)')
  return (
    <View style={styles.sheet}>
      <Text style={styles.title}>{t('session.freshStart.title', 'Start this request fresh?')}</Text>
      <Text style={styles.message}>
        {t(
          'session.freshStart.description',
          'A new chat goes on with your request. Its agent gets what is listed here and nothing this chat’s agent wrote. Your files and this chat stay as they are.'
        )}
      </Text>
      {isWorking ? (
        <Text style={styles.message}>
          {t(
            'session.freshStart.working',
            'Work is still going on in this chat. Starting fresh stops all of it.'
          )}
        </Text>
      ) : null}
      <Text style={styles.heading}>{t('session.freshStart.kept', 'Carried over')}</Text>
      {kept.map((item) => (
        <KeptItem key={item.id} item={item} />
      ))}
      {left.length > 0 ? (
        <Text style={styles.heading}>
          {t('session.freshStart.left', 'Left behind in this chat')}
        </Text>
      ) : null}
      {left.map((entry) => (
        <Text key={entry.kind} style={styles.message}>
          {mobileFreshStartLeft(entry, t)}
        </Text>
      ))}
      {endingLimits?.map((limit) => (
        <Text key={limit} style={styles.message}>
          {mobileFreshStartEndingLimit(limit, t)}
        </Text>
      ))}
      {corrections ? (
        <Text style={styles.message}>
          {corrections.costUnknown
            ? t(
                'session.freshStart.costUnknown',
                'Quirky can’t tell what this request has cost, so the new chat gets no automatic correction.'
              )
            : t(
                'session.freshStart.corrections',
                'Automatic corrections left for this request: {{count}}. A new chat adds none.',
                { count: corrections.remaining }
              )}
        </Text>
      ) : null}
      <TextInput
        accessibilityLabel={noteLabel}
        placeholder={noteLabel}
        placeholderTextColor={colors.textMuted}
        style={styles.note}
        value={note}
        maxLength={FRESH_START_NOTE_LIMIT}
        editable={!isStarting}
        multiline
        onChangeText={setNote}
      />
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ disabled: isStarting, busy: isStarting }}
        disabled={isStarting}
        onPress={() => flow.confirm(note)}
        style={[styles.start, isStarting && styles.startDisabled]}
      >
        <Text style={styles.startText}>
          {isStarting ? t('session.freshStart.starting', 'Starting…') : mobileStartFreshWords(t)}
        </Text>
      </Pressable>
    </View>
  )
}

/** Shows what the computer says a new chat would be given and asks once, then says why when none
 *  was made. One drawer holds each step, because iOS can't swap one sheet for another at once. */
export function MobileFreshStartSheet({
  step,
  flow
}: {
  step: FreshStartStep
  flow: FreshStartFlow
}): React.JSX.Element | null {
  const t = useMobileTranslation()
  if (step.at === 'idle' || step.at === 'checking') {
    return null
  }
  // A notice closes after its own confirm press, which may already have moved on.
  const close = () => {
    if (flow.getStep() === step) {
      flow.close()
    }
  }
  const closeLabel = t('session.freshStart.close', 'Close')
  return (
    <BottomDrawer visible onClose={close}>
      {step.at === 'stopped' ? (
        <ConfirmContent
          title={t('session.freshStart.stoppedTitle', 'No new chat yet')}
          message={mobileFreshStartStop(step.reason, t)}
          confirmLabel={t('session.freshStart.again', 'Check again')}
          cancelLabel={closeLabel}
          onConfirm={flow.again}
          onCancel={close}
        />
      ) : step.preview.startedAs ? (
        <ConfirmContent
          title={t('session.freshStart.startedTitle', 'Already started fresh')}
          message={t('session.freshStart.started', 'This request goes on in another chat.')}
          confirmLabel={t('session.freshStart.openChat', 'Open that chat')}
          cancelLabel={closeLabel}
          onConfirm={() => flow.confirm()}
          onCancel={close}
        />
      ) : (
        <Preview preview={step.preview} isStarting={step.at === 'starting'} flow={flow} />
      )}
    </BottomDrawer>
  )
}

const styles = themedStyleSheet(() => ({
  sheet: { gap: spacing.sm, paddingBottom: spacing.lg },
  title: { fontSize: 16, fontWeight: '700', color: colors.textPrimary },
  message: { fontSize: typography.bodySize, color: colors.textSecondary, lineHeight: 20 },
  heading: {
    fontSize: typography.bodySize,
    fontWeight: '600',
    color: colors.textPrimary,
    marginTop: spacing.sm
  },
  label: { fontSize: typography.metaSize, color: colors.textSecondary },
  text: { fontSize: typography.bodySize, color: colors.textPrimary, lineHeight: 20 },
  note: {
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    backgroundColor: colors.bgPanel,
    borderRadius: radii.input,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    marginTop: spacing.sm,
    color: colors.textPrimary,
    fontSize: typography.bodySize
  },
  start: {
    marginTop: spacing.sm,
    backgroundColor: colors.accent,
    borderRadius: radii.button,
    paddingVertical: spacing.sm + 2,
    alignItems: 'center'
  },
  startDisabled: { opacity: 0.5 },
  startText: { color: colors.onAccent, fontSize: typography.bodySize, fontWeight: '600' }
}))
