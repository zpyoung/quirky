import { Pressable, Text, View } from 'react-native'
import { INLINE_TEXT_SELECTION } from '../../components/inline-text-selection'
import { MobileMarkdown } from '../../components/MobileMarkdown'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { colors, radii, spacing, typography } from '../../theme/mobile-theme'
import { themedStyleSheet } from '../../theme/themed-styles'
import { useMobileColorScheme } from '../../theme/use-mobile-color-scheme'
import { useMobileNativeChatDisclosure } from '../mobile-native-chat-disclosure-store'
import { MONO_SIZE, scaledType } from '../mobile-native-chat-message-styles'
import type {
  DecisionEvidence,
  DecisionEvidenceRow,
  DecisionEvidenceTone
} from './mobile-decision-evidence'

const ROWS_SHOWN_FIRST = 8
const CODE_LINES_SHOWN_FIRST = 16

type Drawn = { disclosureKey: string; fontScale: number }

const toneStyle = (tone: DecisionEvidenceTone | undefined) => {
  switch (tone) {
    case 'good':
      return styles.good
    case 'warn':
      return styles.warn
    case 'bad':
      return styles.bad
    default:
      return undefined
  }
}

function ShowAll({
  count,
  fontScale,
  onPress
}: {
  count: number
  fontScale: number
  onPress: () => void
}): React.JSX.Element {
  const t = useMobileTranslation()
  return (
    <Pressable
      style={({ pressed }) => [styles.showAll, pressed && styles.pressed]}
      onPress={onPress}
      accessibilityRole="button"
    >
      <Text style={[styles.showAllText, scaledType(typography.bodySize, fontScale)]}>
        {t('session.decision.showAll', 'Show all {{count}}', { count })}
      </Text>
    </Pressable>
  )
}

function Rows({
  rows,
  disclosureKey,
  fontScale
}: Drawn & { rows: readonly DecisionEvidenceRow[] }): React.JSX.Element {
  const [showsAll, setShowsAll] = useMobileNativeChatDisclosure(disclosureKey, false)
  const shown = showsAll ? rows : rows.slice(0, ROWS_SHOWN_FIRST)
  const line = scaledType(typography.bodySize, fontScale)
  return (
    <View style={styles.rows}>
      {shown.map(({ label, lines, tone }, index) => (
        <View
          key={index}
          accessible
          accessibilityLabel={[label, ...lines.map(({ text }) => text)].join(', ')}
        >
          <Text style={[styles.rowLabel, line]}>{label}</Text>
          {lines.map(({ text, strong }, at) => (
            <Text
              key={at}
              style={[styles.rowLine, line, at === 0 && toneStyle(tone), strong && styles.strong]}
            >
              {text}
            </Text>
          ))}
        </View>
      ))}
      {shown.length < rows.length ? (
        <ShowAll count={rows.length} fontScale={fontScale} onPress={() => setShowsAll(true)} />
      ) : null}
    </View>
  )
}

function Code({
  title,
  text,
  notes,
  disclosureKey,
  fontScale
}: Drawn & Omit<Extract<DecisionEvidence, { kind: 'code' }>, 'kind'>): React.JSX.Element {
  const [showsAll, setShowsAll] = useMobileNativeChatDisclosure(disclosureKey, false)
  const lines = text.replace(/\n$/, '').split('\n')
  const cut = !showsAll && lines.length > CODE_LINES_SHOWN_FIRST
  return (
    <View style={styles.rows}>
      {title ? <Text style={[styles.mono, scaledType(MONO_SIZE, fontScale)]}>{title}</Text> : null}
      {/* Wraps instead of scrolling sideways, so no line is hidden behind a gesture. */}
      <View style={styles.code}>
        <Text
          selectable={INLINE_TEXT_SELECTION}
          style={[styles.mono, scaledType(MONO_SIZE, fontScale)]}
        >
          {(cut ? lines.slice(0, CODE_LINES_SHOWN_FIRST) : lines).join('\n')}
        </Text>
      </View>
      {cut ? (
        <ShowAll count={lines.length} fontScale={fontScale} onPress={() => setShowsAll(true)} />
      ) : null}
      {notes.length > 0 ? (
        <Rows rows={notes} disclosureKey={`${disclosureKey}:notes`} fontScale={fontScale} />
      ) : null}
    </View>
  )
}

/** One content node of a decision as text a phone can hold. */
export function MobileDecisionEvidence({
  evidence,
  disclosureKey,
  fontScale
}: Drawn & { evidence: DecisionEvidence }): React.JSX.Element {
  useMobileColorScheme()
  const t = useMobileTranslation()
  const body = scaledType(typography.bodySize, fontScale)
  switch (evidence.kind) {
    case 'markdown':
      return <MobileMarkdown content={evidence.text} textScale={fontScale} />
    case 'note':
      return (
        <View style={styles.note}>
          <Text style={[styles.rowLabel, body, toneStyle(evidence.tone)]}>{evidence.text}</Text>
        </View>
      )
    case 'rows':
      return <Rows rows={evidence.rows} disclosureKey={disclosureKey} fontScale={fontScale} />
    case 'code':
      return <Code {...evidence} disclosureKey={disclosureKey} fontScale={fontScale} />
    case 'desktop-only':
      return (
        <View style={styles.note}>
          <Text style={[styles.rowLabel, body]}>
            {evidence.words ? `${evidence.name}: ${evidence.words}` : evidence.name}
          </Text>
          <Text style={[styles.rowLine, scaledType(typography.metaSize, fontScale)]}>
            {t('session.decision.seeOnDesktop', 'Open this chat on your Mac to see it.')}
          </Text>
        </View>
      )
  }
}

const styles = themedStyleSheet(() => ({
  rows: { gap: spacing.sm },
  rowLabel: { color: colors.textPrimary },
  rowLine: { color: colors.textSecondary },
  strong: { color: colors.textPrimary, fontWeight: '600' },
  good: { color: colors.statusGreen },
  warn: { color: colors.statusAmber },
  bad: { color: colors.statusRed },
  note: {
    gap: spacing.xs,
    padding: spacing.sm,
    borderRadius: radii.row,
    backgroundColor: colors.bgRaised
  },
  code: { padding: spacing.sm, borderRadius: radii.row, backgroundColor: colors.bgRaised },
  mono: { color: colors.textPrimary, fontFamily: typography.monoFamily },
  showAll: { minHeight: 44, minWidth: 44, justifyContent: 'center', alignSelf: 'flex-start' },
  showAllText: { color: colors.textSecondary, fontWeight: '600' },
  pressed: { opacity: 0.6 }
}))
