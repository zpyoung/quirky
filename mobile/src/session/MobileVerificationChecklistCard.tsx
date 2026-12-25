import {
  Ban,
  CheckCircle2,
  CircleDashed,
  CircleHelp,
  CircleSlash,
  ExternalLink,
  History,
  LoaderCircle,
  XCircle,
  type LucideIcon
} from 'lucide-react-native'
import { StyleSheet, Text, View, Pressable } from 'react-native'
import {
  isOpenVerificationItem,
  type CompletionClaim,
  type VerificationChecklist,
  type VerificationItem
} from '../../../src/shared/verification-checklist'
import { INLINE_TEXT_SELECTION } from '../components/inline-text-selection'
import type { Translate } from '../i18n/mobile-i18n'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { openExternalLink } from '../platform/external-link'
import { colors, radii, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import {
  MobileClaimStatements,
  MobileClaimUpdates,
  MobileClaimWarningLine,
  MobileItemClaimNotes
} from './MobileCompletionClaimNotes'
import { scaledType } from './mobile-native-chat-message-styles'
import {
  checkReasonWords,
  checkStatusWord,
  correctionWords
} from './mobile-verification-checklist-words'

const STATUS_ICONS: Record<VerificationItem['status'], LucideIcon> = {
  passed: CheckCircle2,
  failed: XCircle,
  pending: LoaderCircle,
  skipped: CircleSlash,
  unavailable: CircleHelp,
  stale: History,
  canceled: Ban,
  unverified: CircleDashed
}

function detailWords(item: VerificationItem, t: Translate): string | null {
  switch (item.before) {
    case 'failed':
      return t('session.checks.failedBefore', 'An earlier run failed before the change')
    case 'not-captured':
      return t('session.checks.noFailingRun', 'No failing run was seen before the change')
    default:
      return item.note ?? checkReasonWords(item.reason, t)
  }
}

function ChecklistRow({
  item,
  claim,
  fontScale
}: {
  item: VerificationItem
  claim: CompletionClaim | undefined
  fontScale: number
}): React.JSX.Element {
  const t = useMobileTranslation()
  const Icon = STATUS_ICONS[item.status]
  const status = checkStatusWord(item.status, t)
  const detail = detailWords(item, t)
  const url = item.evidence.find((each) => each.url)?.url
  const meta = [styles.meta, scaledType(typography.metaSize, fontScale)]
  return (
    <View testID={`check-${item.id}`}>
      <View style={styles.row}>
        <View
          style={styles.words}
          accessible
          accessibilityLabel={[item.title, status, detail].filter(Boolean).join(', ')}
        >
          <Icon
            size={14 * fontScale}
            color={item.status === 'failed' ? colors.statusRed : colors.textSecondary}
          />
          <View style={styles.text}>
            <Text
              selectable={INLINE_TEXT_SELECTION}
              style={[styles.title, scaledType(typography.bodySize, fontScale)]}
            >
              {item.title}
            </Text>
            <Text style={meta}>{detail ? `${status} · ${detail}` : status}</Text>
          </View>
        </View>
        {url ? (
          <Pressable
            accessibilityRole="link"
            accessibilityLabel={`${t('session.checks.openLog', 'Open log')}: ${item.title}`}
            hitSlop={12}
            onPress={() => openExternalLink(url)}
          >
            <ExternalLink size={14 * fontScale} color={colors.textMuted} />
          </Pressable>
        ) : null}
      </View>
      {claim ? <MobileItemClaimNotes item={item} claim={claim} fontScale={fontScale} /> : null}
    </View>
  )
}

/** Desktop's checklist card: the same items, statuses and reasons, open ones first. */
export function MobileVerificationChecklistCard({
  checklist,
  fontScale
}: {
  checklist: VerificationChecklist
  fontScale: number
}): React.JSX.Element {
  useMobileColorScheme()
  const t = useMobileTranslation()
  const { items, omitted, openCount, requirements, impact, superseded, correction, claim } =
    checklist
  const total = items.length + omitted
  const summary = superseded
    ? t('session.checks.superseded', 'Replaced by a later turn')
    : total === 0
      ? t('session.checks.none', 'Nothing left to check')
      : t('session.checks.passedOf', '{{passed}} of {{total}} passed', {
          passed: total - openCount,
          total
        })
  const ordered = superseded
    ? []
    : [
        ...items.filter(isOpenVerificationItem),
        ...items.filter((item) => !isOpenVerificationItem(item))
      ]
  const correctionNote = correction && !superseded ? correctionWords(correction, t) : null
  const notes =
    superseded || total === 0
      ? [correctionNote]
      : [
          correctionNote,
          omitted > 0
            ? t('session.checks.omitted', '{{count}} more not shown', { count: omitted })
            : null,
          impact === 'unknown'
            ? t(
                'session.checks.impactUnknown',
                'Quirky can’t tell what this chat changed, so every check is listed.'
              )
            : null,
          requirements.coverage === 'none'
            ? t(
                'session.checks.noRequirements',
                'Without approved requirements, a behavior no check covers can’t show here.'
              )
            : requirements.coverage === 'last-known'
              ? t(
                  'session.checks.lastKnownRequirements',
                  'Quirky can’t reach the approved requirements. These are the last ones it read.'
                )
              : null
        ]
  return (
    <View style={styles.card}>
      <Text
        accessibilityRole="header"
        style={[styles.heading, scaledType(typography.bodySize, fontScale)]}
      >
        {`${t('session.checks.label', 'Checks')} · ${summary}`}
      </Text>
      {claim && !superseded ? <MobileClaimWarningLine claim={claim} fontScale={fontScale} /> : null}
      {ordered.map((item) => (
        <ChecklistRow key={item.id} item={item} claim={claim} fontScale={fontScale} />
      ))}
      {notes.map((note) =>
        note === null ? null : (
          <Text key={note} style={[styles.meta, scaledType(typography.metaSize, fontScale)]}>
            {note}
          </Text>
        )
      )}
      {superseded ? (
        <MobileClaimUpdates checklist={checklist} fontScale={fontScale} />
      ) : (
        <MobileClaimStatements checklist={checklist} fontScale={fontScale} />
      )}
    </View>
  )
}

const styles = themedStyleSheet(() => ({
  card: {
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderSubtle,
    borderRadius: radii.row,
    backgroundColor: colors.bgPanel,
    padding: spacing.md,
    gap: spacing.sm
  },
  heading: {
    color: colors.textPrimary,
    fontWeight: '600'
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm
  },
  words: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.sm
  },
  text: { flex: 1 },
  title: { color: colors.textPrimary },
  meta: { color: colors.textMuted }
}))
