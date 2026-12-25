import { Text, View } from 'react-native'
import { claimNeedsShowing } from '../../../src/shared/completion-claim-display'
import type {
  CompletionClaim,
  VerificationChecklist,
  VerificationItem
} from '../../../src/shared/verification-checklist'
import { INLINE_TEXT_SELECTION } from '../components/inline-text-selection'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { colors, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import {
  evidenceWords,
  reportedWords,
  traceWords,
  warningWords
} from './mobile-completion-claim-words'
import { scaledType } from './mobile-native-chat-message-styles'
import { checkStatusWord } from './mobile-verification-checklist-words'

type LineProps = { fontScale: number; children: string; tone?: 'warning' | 'name' | 'ids' }

function Line({ fontScale, children, tone }: LineProps): React.JSX.Element {
  return (
    <Text
      selectable={INLINE_TEXT_SELECTION}
      style={[styles.line, tone && styles[tone], scaledType(typography.metaSize, fontScale)]}
    >
      {children}
    </Text>
  )
}

function EvidenceIds({
  ids,
  name,
  fontScale
}: {
  ids: readonly string[]
  /** Whose statement these stand for, where the lines around them don't say so. */
  name?: string
  fontScale: number
}): React.JSX.Element | null {
  const t = useMobileTranslation()
  return ids.length > 0 ? (
    <Line fontScale={fontScale} tone="ids">
      {name ? `${name}: ${ids.join(', ')}` : evidenceWords(ids, t)}
    </Line>
  ) : null
}

/** What the finished turn said of one item, and what it lacks there. */
export function MobileItemClaimNotes({
  item,
  claim,
  fontScale
}: {
  item: VerificationItem
  claim: CompletionClaim
  fontScale: number
}): React.JSX.Element | null {
  const t = useMobileTranslation()
  const reported = claim.reported.find((each) => each.item === item.id)
  const warning = claim.warnings.find((each) => each.item === item.id)
  if (!reported && !warning) {
    return null
  }
  return (
    <View>
      {reported ? (
        <>
          <Line fontScale={fontScale}>{reportedWords(reported.said, t)}</Line>
          <EvidenceIds ids={[reported.evidence]} fontScale={fontScale} />
        </>
      ) : null}
      {warning ? (
        <>
          <Line fontScale={fontScale} tone="warning">
            {warningWords(warning.kind, t)}
          </Line>
          <EvidenceIds
            name={t('session.checks.claimObserved', 'Quirky observed')}
            ids={warning.observed}
            fontScale={fontScale}
          />
          <EvidenceIds
            name={t('session.checks.claimVerified', 'Verified')}
            ids={warning.verified}
            fontScale={fontScale}
          />
        </>
      ) : null}
    </View>
  )
}

export function MobileClaimWarningLine({
  claim,
  fontScale
}: {
  claim: CompletionClaim
  fontScale: number
}): React.JSX.Element | null {
  const t = useMobileTranslation()
  return claim.warnings.length > 0 ? (
    <Line fontScale={fontScale} tone="warning">
      {t(
        'session.checks.claimWarning',
        'The agent finished, but not everything has a current independent pass.'
      )}
    </Line>
  ) : null
}

/** What became of the items after the turn finished. Its claim stays as it was made. */
export function MobileClaimUpdates({
  checklist: { items, claim },
  fontScale
}: {
  checklist: VerificationChecklist
  fontScale: number
}): React.JSX.Element | null {
  const t = useMobileTranslation()
  if (!claim || claim.later.length === 0) {
    return null
  }
  const titles = new Map(items.map(({ id, title }) => [id, title]))
  return (
    <View>
      <Line fontScale={fontScale} tone="name">
        {t('session.checks.claimLater', 'Since then')}
      </Line>
      {claim.later.map(({ item, from, to, at, evidence }) => (
        <View key={`${item} ${at}`}>
          <Line fontScale={fontScale}>
            {`${titles.get(item) ?? item}: ${checkStatusWord(from, t)} → ${checkStatusWord(to, t)}`}
          </Line>
          <EvidenceIds ids={evidence} fontScale={fontScale} />
        </View>
      ))}
    </View>
  )
}

/** Keeps apart what the agent said, what Quirky saw and what the check plan verified. */
export function MobileClaimStatements({
  checklist,
  fontScale
}: {
  checklist: VerificationChecklist
  fontScale: number
}): React.JSX.Element | null {
  const t = useMobileTranslation()
  const { claim, items, omitted, openCount } = checklist
  if (!claim || !claimNeedsShowing(claim)) {
    return null
  }
  const total = items.length + omitted
  return (
    <View style={styles.statements}>
      <View>
        <Line fontScale={fontScale} tone="name">
          {t('session.checks.claimReported', 'Agent reported')}
        </Line>
        <Line fontScale={fontScale}>
          {claim.reported.length > 0
            ? t('session.checks.claimFinished', 'Finished the request and reported check results.')
            : t(
                'session.checks.claimUnknown',
                'Finished the request. It sent no structured report, so what it claims about each check isn’t known.'
              )}
        </Line>
        <EvidenceIds ids={[claim.id]} fontScale={fontScale} />
      </View>
      <View>
        <Line fontScale={fontScale} tone="name">
          {t('session.checks.claimObserved', 'Quirky observed')}
        </Line>
        {claim.observed.length > 0 ? (
          <Line fontScale={fontScale}>
            {t(
              'session.checks.claimOtherTests',
              'Other test commands: {{count}}. They verify none of these checks.',
              { count: claim.observed.length }
            )}
          </Line>
        ) : null}
        <Line fontScale={fontScale}>{traceWords(claim.trace.state, t)}</Line>
        <EvidenceIds
          ids={[...claim.observed.map(({ evidence }) => evidence), ...claim.trace.evidence]}
          fontScale={fontScale}
        />
      </View>
      <View>
        <Line fontScale={fontScale} tone="name">
          {t('session.checks.claimVerified', 'Verified')}
        </Line>
        <Line fontScale={fontScale}>
          {t(
            'session.checks.claimVerifiedCount',
            '{{passed}} of {{total}} have a current independent pass.',
            { passed: total - openCount, total }
          )}
        </Line>
      </View>
      <MobileClaimUpdates checklist={checklist} fontScale={fontScale} />
    </View>
  )
}

const styles = themedStyleSheet(() => ({
  statements: { gap: spacing.sm },
  line: { color: colors.textMuted },
  warning: { color: colors.statusAmber },
  name: { color: colors.textSecondary, fontWeight: '600' },
  ids: { fontFamily: typography.monoFamily }
}))
