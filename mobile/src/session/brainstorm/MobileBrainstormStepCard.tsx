import { useState } from 'react'
import { Text, View } from 'react-native'
import { Check } from 'lucide-react-native'
import type { BrainstormAnswer } from '../../../../src/shared/agent-session-brainstorm/brainstorm-events'
import {
  specBlockId,
  stepBlockId,
  type AgentJournalBrainstormStateItem
} from '../../../../src/shared/agent-session-brainstorm/brainstorm-journal-items'
import type { BrainstormStep } from '../../../../src/shared/agent-session-brainstorm/brainstorm-steps'
import { MOBILE_RUNTIME_CLIENT_CAPABILITIES } from '../../transport/mobile-runtime-client-capabilities'
import { colors, radii, spacing, typography } from '../../theme/mobile-theme'
import { themedStyleSheet } from '../../theme/themed-styles'
import { useMobileColorScheme } from '../../theme/use-mobile-color-scheme'
import {
  BrainstormActionRow,
  BrainstormButton,
  BrainstormMarkdown,
  BrainstormPreview,
  BrainstormTextField,
  brainstormStyles
} from './MobileBrainstormControls'
import { MobileBrainstormApproachesForm } from './MobileBrainstormApproachesForm'
import { MobileBrainstormHandOffForm } from './MobileBrainstormHandOffForm'
import { MobileBrainstormMockFrame } from './MobileBrainstormMockFrame'
import { MobileBrainstormSectionThread } from './MobileBrainstormSectionThread'
import { MobileBrainstormQuestionsForm } from './MobileBrainstormQuestionsForm'
import {
  mobileBrainstormBlockThreads,
  mobileBrainstormCollapsedLine,
  mobileBrainstormHasInteractiveMock,
  type MobileBrainstormStepEntry
} from './mobile-brainstorm-model'
import { parseMockScreens, type MockScreen } from './mobile-brainstorm-mock'
import type { MobileBrainstormActions } from './mobile-brainstorm-operations'
import { useMobileBrainstormDraft } from './use-mobile-brainstorm-draft'
import { useMobileBrainstormSubmission } from './use-mobile-brainstorm-submission'

type Props = {
  entry: MobileBrainstormStepEntry
  /** Null while the host cannot be reached, which leaves every card read-only. */
  actions: MobileBrainstormActions | null
  workspaceKind?: AgentJournalBrainstormStateItem['workspaceKind']
  /** What this phone advertises; without the mock frame a mock review is opened on the desktop. */
  capabilities?: readonly string[]
}

/**
 * One brainstorm step as a card in the chat: answerable while it is open, one line once settled.
 * Answers go to the host through `agentSession.brainstorm.submit`, or `confirmEdit` for an edit card.
 */
export function MobileBrainstormStepCard({
  entry,
  actions,
  workspaceKind,
  capabilities = MOBILE_RUNTIME_CLIENT_CAPABILITIES
}: Props): React.JSX.Element {
  const { step } = entry
  if (!step) {
    return (
      <View style={styles.collapsed}>
        <Text style={styles.collapsedText}>
          This brainstorm step can't be shown here. Open on desktop.
        </Text>
      </View>
    )
  }
  if (entry.state !== 'open') {
    return (
      <View style={styles.collapsed}>
        <Check size={13} color={colors.statusGreen} strokeWidth={3} />
        <Text style={styles.collapsedText} numberOfLines={1}>
          {mobileBrainstormCollapsedLine(entry)}
        </Text>
      </View>
    )
  }
  return (
    <OpenStepCard
      entry={entry}
      step={step}
      actions={actions}
      workspaceKind={workspaceKind}
      interactiveMock={mobileBrainstormHasInteractiveMock(capabilities)}
    />
  )
}

function OpenStepCard({
  entry,
  step,
  actions,
  workspaceKind,
  interactiveMock
}: {
  entry: MobileBrainstormStepEntry
  step: BrainstormStep
  actions: MobileBrainstormActions | null
  workspaceKind: AgentJournalBrainstormStateItem['workspaceKind'] | undefined
  interactiveMock: boolean
}): React.JSX.Element {
  useMobileColorScheme()
  const { busy, error, setError, run } = useMobileBrainstormSubmission()
  const { draft, update } = useMobileBrainstormDraft(
    actions,
    entry.stepId,
    step.kind,
    step.kind !== 'edit-card' && step.kind !== 'done'
  )
  const disabled = busy || actions === null
  const submit = (answer: BrainstormAnswer) => {
    if (actions) {
      void run(() => actions.submit(entry.stepId, answer))
    }
  }
  const confirm = (decision: 'confirm' | 'cancel') => {
    if (actions) {
      void run(() => actions.confirmEdit(entry.stepId, decision))
    }
  }
  const comment = draft.comment?.trim()
  const note = comment ? { comment } : {}
  const designAnswer = (verdict: 'looks-right' | 'needs-changes'): BrainstormAnswer => ({
    kind: 'design-section',
    verdict,
    ...note
  })
  const specAnswer = (verdict: 'sign-off' | 'changes'): BrainstormAnswer => ({
    kind: 'spec-review',
    verdict,
    ...note
  })

  return (
    <View style={styles.card}>
      <Text style={styles.title}>{step.title}</Text>
      {step.intro_md ? <BrainstormMarkdown text={step.intro_md} /> : null}
      {step.changed ? (
        <Text style={brainstormStyles.muted}>{`Changed: ${step.changed.summary}`}</Text>
      ) : null}
      {actions === null ? <Text style={styles.offline}>Reconnecting to the host...</Text> : null}

      {step.kind === 'questions' ? (
        <MobileBrainstormQuestionsForm
          step={step}
          draft={draft}
          disabled={disabled}
          error={error}
          onDraft={update}
          onSubmit={submit}
        />
      ) : null}
      {step.kind === 'approaches' ? (
        <MobileBrainstormApproachesForm
          step={step}
          draft={draft}
          disabled={disabled}
          error={error}
          onDraft={update}
          onSubmit={submit}
        />
      ) : null}
      {step.kind === 'hand-off' ? (
        <MobileBrainstormHandOffForm
          step={step}
          workspaceKind={workspaceKind}
          draft={draft}
          disabled={disabled}
          error={error}
          onDraft={update}
          onSubmit={submit}
        />
      ) : null}
      {step.kind === 'design-section' ? (
        <View>
          <Text style={brainstormStyles.muted}>{`Section ${step.index} of ${step.total}`}</Text>
          {step.sections.map((section) => (
            <View key={section.id} style={brainstormStyles.section}>
              <Text style={brainstormStyles.heading}>{section.title}</Text>
              {section.body_md ? <BrainstormMarkdown text={section.body_md} /> : null}
              {section.body_html ? (
                <BrainstormPreview html={section.body_html} title={section.title} />
              ) : null}
              {section.diagram ? (
                <BrainstormMarkdown text={`\`\`\`mermaid\n${section.diagram}\n\`\`\``} />
              ) : null}
              <MobileBrainstormSectionThread
                blockId={stepBlockId(entry.stepId, section.id)}
                threads={mobileBrainstormBlockThreads(
                  entry.threads,
                  stepBlockId(entry.stepId, section.id)
                )}
                actions={actions}
              />
            </View>
          ))}
          <BrainstormTextField
            value={draft.comment ?? ''}
            onChangeText={(text) => update({ comment: text })}
            placeholder="Comment (optional)"
            disabled={disabled}
          />
          <BrainstormActionRow error={error}>
            <BrainstormButton
              label="Needs changes"
              disabled={disabled}
              onPress={() => submit(designAnswer('needs-changes'))}
            />
            <BrainstormButton
              label="Looks right"
              primary
              disabled={disabled}
              onPress={() => submit(designAnswer('looks-right'))}
            />
          </BrainstormActionRow>
        </View>
      ) : null}
      {step.kind === 'spec-review' ? (
        <View>
          {step.sections.map((section) => (
            <View key={section.id} style={brainstormStyles.section}>
              <Text style={brainstormStyles.heading}>{section.title}</Text>
              <BrainstormMarkdown text={section.body_md} />
              <MobileBrainstormSectionThread
                blockId={specBlockId(section.id)}
                threads={mobileBrainstormBlockThreads(entry.threads, specBlockId(section.id))}
                actions={actions}
              />
            </View>
          ))}
          <BrainstormTextField
            value={draft.comment ?? ''}
            onChangeText={(text) => update({ comment: text })}
            placeholder="Comment (optional)"
            disabled={disabled}
          />
          <BrainstormActionRow error={error}>
            <BrainstormButton
              label="Request changes"
              disabled={disabled}
              onPress={() => submit(specAnswer('changes'))}
            />
            <BrainstormButton
              label="Sign off"
              primary
              disabled={disabled}
              onPress={() => submit(specAnswer('sign-off'))}
            />
          </BrainstormActionRow>
        </View>
      ) : null}
      {step.kind === 'edit-card' ? (
        <View>
          <Text style={brainstormStyles.muted}>{`From: ${step.from}`}</Text>
          <Text style={brainstormStyles.heading}>{`To: ${step.to}`}</Text>
          {step.invalidates.map((each) => (
            <Text key={`${each.step_id ?? ''}:${each.label}`} style={brainstormStyles.muted}>
              {`Redoes: ${each.label}`}
            </Text>
          ))}
          <BrainstormActionRow error={error}>
            <BrainstormButton
              label="Cancel"
              disabled={disabled}
              onPress={() => confirm('cancel')}
            />
            <BrainstormButton
              label="Confirm"
              primary
              disabled={disabled}
              onPress={() => confirm('confirm')}
            />
          </BrainstormActionRow>
        </View>
      ) : null}
      {step.kind === 'mock-review' ? (
        <MockReview
          entry={entry}
          version={step.version}
          title={step.title}
          actions={actions}
          interactiveMock={interactiveMock}
          onFailure={setError}
          error={error}
        />
      ) : null}
      {step.kind === 'done' ? <BrainstormMarkdown text={step.message_md} /> : null}
    </View>
  )
}

function MockReview({
  entry,
  version,
  title,
  actions,
  interactiveMock,
  onFailure,
  error
}: {
  entry: MobileBrainstormStepEntry
  version: number
  title: string
  actions: MobileBrainstormActions | null
  interactiveMock: boolean
  onFailure: (message: string | null) => void
  error: string | null
}): React.JSX.Element {
  useMobileColorScheme()
  const [mock, setMock] = useState<{ html: string; screens: MockScreen[] } | null>(null)
  const [loading, setLoading] = useState(false)
  if (!interactiveMock) {
    return <Text style={styles.desktopOnly}>Open on desktop</Text>
  }
  const open = async () => {
    if (!actions) {
      return
    }
    setLoading(true)
    onFailure(null)
    const read = await actions.readMock(version)
    setLoading(false)
    if (read) {
      setMock({ html: read.html, screens: parseMockScreens(read.screens) })
    } else {
      onFailure('Could not load the mock.')
    }
  }
  return (
    <View>
      <BrainstormActionRow error={error}>
        <BrainstormButton
          label={loading ? 'Opening...' : 'Review the mock'}
          primary
          disabled={loading || actions === null}
          onPress={() => void open()}
        />
      </BrainstormActionRow>
      {mock && actions ? (
        <MobileBrainstormMockFrame
          version={version}
          title={title}
          html={mock.html}
          screens={mock.screens}
          onClose={() => setMock(null)}
          onComment={(blockId, text) => actions.comment(blockId, text)}
          onVerdict={(verdict, comment, visited) =>
            actions.submit(entry.stepId, {
              kind: 'mock-review',
              verdict,
              visited,
              ...(comment ? { comment } : {})
            })
          }
        />
      ) : null}
    </View>
  )
}

const styles = themedStyleSheet(() => ({
  card: {
    marginHorizontal: spacing.md,
    marginVertical: spacing.sm,
    padding: spacing.md,
    gap: spacing.xs,
    borderRadius: radii.card,
    backgroundColor: colors.bgPanel,
    borderWidth: 1,
    borderColor: colors.borderSubtle
  },
  title: { color: colors.accent, fontSize: typography.bodySize, fontWeight: '700' },
  offline: { color: colors.statusAmber, fontSize: typography.metaSize },
  desktopOnly: { color: colors.textSecondary, fontSize: typography.bodySize, fontWeight: '600' },
  collapsed: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs
  },
  collapsedText: { flex: 1, color: colors.textMuted, fontSize: typography.metaSize }
}))
