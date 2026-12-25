import { useContext, useMemo, useRef, type ReactNode } from 'react'
import { Text, View } from 'react-native'
import type { AgentJournalVisualItem } from '../../../../src/shared/agent-session-journal-v1-items'
import type { ViewAnswering } from '../../../../src/shared/view-spec/view-answering'
import {
  readStoredViewInteraction,
  viewInteractionState
} from '../../../../src/shared/view-spec/view-interaction-record'
import { viewReplyKey } from '../../../../src/shared/view-spec/view-reply-progress'
import type { ViewSpec } from '../../../../src/shared/view-spec/view-spec-types'
import type { VisualRenderItem } from '../../../../src/shared/view-spec/visual-item-spec'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { colors, radii, spacing, typography } from '../../theme/mobile-theme'
import { themedStyleSheet } from '../../theme/themed-styles'
import { useMobileColorScheme } from '../../theme/use-mobile-color-scheme'
import { scaledType } from '../mobile-native-chat-message-styles'
import { hasDesktopOnlyEvidence } from './mobile-decision-evidence'
import { MobileDecisionHostContext } from './mobile-decision-host-context'
import { answerWords } from './mobile-decision-words'
import type { FocusableControl } from './MobileDecisionField'
import { MobileDecisionNode } from './MobileDecisionNode'
import { MobileDecisionStatus } from './MobileDecisionStatus'
import { useMobileDecisionAnswering } from './use-mobile-decision-answering'
import { useMobileDecisionSpec } from './use-mobile-decision-spec'

function Card({
  title,
  fontScale,
  children
}: {
  title: string
  fontScale: number
  children: ReactNode
}): React.JSX.Element {
  return (
    <View style={styles.card} testID="decision-card">
      <Text
        accessibilityRole="header"
        style={[styles.title, scaledType(typography.bodySize + 1, fontScale)]}
      >
        {title}
      </Text>
      {children}
    </View>
  )
}

/** A decision whose card is not all here: the question, and its answer or how to give one. */
function DecisionInWords({
  item,
  loading,
  fontScale
}: {
  item: VisualRenderItem
  loading: boolean
  fontScale: number
}): React.JSX.Element {
  const t = useMobileTranslation()
  const interaction = readStoredViewInteraction(item.body.interaction)
  const reply = interaction?.reply
  const body = [styles.text, scaledType(typography.bodySize, fontScale)]
  const standing = reply
    ? t('session.decision.answered', 'Answered: {{answer}}', { answer: reply.actionLabel })
    : item.body.closed
      ? t('session.decision.closed', 'The agent closed this card without an answer.')
      : loading
        ? t('session.decision.loading', 'Loading the whole card…')
        : t(
            'session.decision.incomplete',
            "This card isn't all here, so it can't take an answer. Reply in a message."
          )
  return (
    <Card title={item.body.title ?? t('session.decision.title', 'Decision')} fontScale={fontScale}>
      <Text style={body}>{interaction?.text}</Text>
      {reply?.fields.map((field) => (
        <Text key={field.id} style={body}>
          {`${field.question} ${answerWords(field, t)}`}
        </Text>
      ))}
      <Text
        accessibilityLiveRegion="polite"
        style={[styles.standing, scaledType(typography.metaSize, fontScale)]}
      >
        {standing}
      </Text>
    </Card>
  )
}

function DrawnDecision({
  spec,
  body,
  fontScale
}: {
  spec: ViewSpec
  body: AgentJournalVisualItem
  fontScale: number
}): React.JSX.Element {
  const host = useContext(MobileDecisionHostContext)
  const { viewId } = body
  const replyKey = viewReplyKey(host?.hostKey ?? '', host?.sessionId ?? '', viewId)
  const surface = host?.surface
  const source = useMemo(
    () => ({ replyKey, viewId, standing: viewInteractionState(body), surface }),
    [body, replyKey, surface, viewId]
  )
  const answering = useMobileDecisionAnswering(spec, source)
  const controls = useRef(new Map<string, FocusableControl>())
  const pressing = useMemo<ViewAnswering>(
    () => ({
      ...answering,
      press: (actionId) => {
        const blockedBy = answering.press(actionId)
        if (blockedBy !== null) {
          controls.current.get(blockedBy)?.focus()
        }
        return blockedBy
      }
    }),
    [answering]
  )
  const question = spec.interaction?.text
  return (
    <Card title={spec.title} fontScale={fontScale}>
      {question && hasDesktopOnlyEvidence(spec.root) ? (
        <Text style={[styles.text, scaledType(typography.bodySize, fontScale)]}>{question}</Text>
      ) : null}
      <MobileDecisionNode
        node={spec.root}
        path="root"
        context={{
          answering: pressing,
          fontScale,
          disclosureKey: `decision:${viewId}`,
          registerControl: (questionId) => (control) => {
            if (control) {
              controls.current.set(questionId, control)
            } else {
              controls.current.delete(questionId)
            }
          }
        }}
      />
      <MobileDecisionStatus answering={pressing} fontScale={fontScale} />
    </Card>
  )
}

/** One decision an agent asked for, answered here or read as text. Controls are drawn only from a
 *  whole spec this build has checked. */
export function MobileDecisionCard({
  item,
  fontScale = 1
}: {
  item: VisualRenderItem
  fontScale?: number
}): React.JSX.Element {
  useMobileColorScheme()
  const host = useContext(MobileDecisionHostContext)
  const online = host !== null && host.surface.answer !== null
  const state = useMobileDecisionSpec(item, online)
  return state.kind === 'ready' ? (
    <DrawnDecision spec={state.spec} body={state.body} fontScale={fontScale} />
  ) : (
    <DecisionInWords
      item={item}
      loading={state.kind === 'loading' && online}
      fontScale={fontScale}
    />
  )
}

const styles = themedStyleSheet(() => ({
  card: {
    gap: spacing.md,
    padding: spacing.md,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    borderRadius: radii.card,
    backgroundColor: colors.bgPanel
  },
  title: { color: colors.textPrimary, fontWeight: '600' },
  text: { color: colors.textPrimary },
  standing: { color: colors.textSecondary }
}))
