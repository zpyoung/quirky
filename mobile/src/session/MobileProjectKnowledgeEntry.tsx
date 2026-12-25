import { useState } from 'react'
import { Pressable, Text, TextInput, View } from 'react-native'
import {
  KNOWLEDGE_LIMITS,
  type KnowledgeEntryView,
  type KnowledgeEvent
} from '../../../src/shared/project-knowledge/project-knowledge'
import {
  eventWords,
  provenanceWords
} from '../../../src/shared/project-knowledge/knowledge-provenance-words'
import {
  confidenceWords,
  holdWords,
  kindWords,
  usageWords
} from '../../../src/shared/project-knowledge/knowledge-words'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { colors, radii, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import type { MobileProjectKnowledge } from './use-mobile-project-knowledge'

/** An entry's past as it is when this opens. Made anew for each revision, which adds to it. */
function EntryHistory({
  read
}: {
  read: () => Promise<readonly KnowledgeEvent[]>
}): React.JSX.Element {
  const translate = useMobileTranslation()
  const [open, setOpen] = useState(false)
  const [events, setEvents] = useState<readonly KnowledgeEvent[] | 'failed' | null>(null)
  const toggle = (): void => {
    setOpen(!open)
    if (!open) {
      void read().then(setEvents, () => setEvents('failed'))
    }
  }
  const label = translate('components.chat.knowledge.history', 'History')
  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ expanded: open }}
        onPress={toggle}
        style={[styles.button, styles.history]}
      >
        <Text style={styles.buttonText}>{label}</Text>
      </Pressable>
      {!open ? null : events === 'failed' ? (
        <Text style={styles.hold}>
          {translate('components.chat.knowledge.historyFailed', 'Its history can’t be read now.')}
        </Text>
      ) : (
        events?.map((event) => (
          <Text key={`${event.revision}:${event.what}:${event.at}`} style={styles.meta}>
            {new Date(event.at).toLocaleString()} · {eventWords(translate, event)}
          </Text>
        ))
      )}
    </>
  )
}

/** One entry with where it came from, whether the agent gets it, and what a person can do with it. */
export function MobileProjectKnowledgeEntry({
  entry,
  entries,
  changing,
  change,
  history
}: {
  entry: KnowledgeEntryView
  /** All of the project's, to show what this one replaces. */
  entries: readonly KnowledgeEntryView[]
} & Pick<MobileProjectKnowledge, 'changing' | 'change' | 'history'>): React.JSX.Element {
  const translate = useMobileTranslation()
  const { id, revision, status, use, holds, kind, confidence, scope } = entry
  const [open, setOpen] = useState<'correct' | 'delete' | null>(null)
  const [draft, setDraft] = useState(entry.text)
  const cancel = translate('components.chat.knowledge.cancel', 'Cancel')
  const button = (label: string, run: () => void, disabled = changing): React.JSX.Element => (
    <Pressable
      key={label}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={run}
      style={[styles.button, disabled && styles.disabled]}
    >
      <Text style={styles.buttonText}>{label}</Text>
    </Pressable>
  )
  const decide = (choice: 'approve' | 'reject' | 'confirm') => (): void =>
    void change({ kind: choice, id, revision })
  const correct = async (): Promise<void> => {
    const text = draft.trim()
    if (await change({ kind: 'correct', id, revision, entry: { kind, text, confidence, scope } })) {
      setOpen(null)
    }
  }
  return (
    <View testID={`knowledge-entry-${id}`} style={styles.entry}>
      <Text style={styles.text}>{entry.text}</Text>
      <Text style={styles.meta}>
        {[
          usageWords(translate, use),
          kindWords(translate, kind),
          confidenceWords(translate, confidence),
          translate('components.chat.context.revision', 'Revision {{revision}}', { revision }),
          ...(entry.sent
            ? [translate('components.chat.context.sentOnce', 'Was in the last request')]
            : [])
        ].join(' · ')}
      </Text>
      {holds.map((hold) => (
        <Text key={JSON.stringify(hold)} style={styles.hold}>
          {holdWords(translate, hold)}
        </Text>
      ))}
      {provenanceWords(translate, entry, entries).map((line) => (
        <Text key={line} style={styles.meta}>
          {line}
        </Text>
      ))}
      {open === 'correct' ? (
        <>
          <TextInput
            accessibilityLabel={translate(
              'components.chat.knowledge.text',
              'What the project should remember'
            )}
            style={styles.input}
            value={draft}
            maxLength={KNOWLEDGE_LIMITS.textBytes}
            editable={!changing}
            multiline
            textAlignVertical="top"
            onChangeText={setDraft}
          />
          <View style={styles.actions}>
            {button(
              translate('components.chat.knowledge.save', 'Save'),
              () => void correct(),
              changing || draft.trim() === ''
            )}
            {button(cancel, () => setOpen(null))}
          </View>
        </>
      ) : open === 'delete' ? (
        <>
          <Text style={styles.meta}>
            {translate(
              'components.chat.knowledge.deleteNote',
              'Its words and history are removed from this chat’s computer. Messages in chats stay as they are.'
            )}
          </Text>
          <View style={styles.actions}>
            {button(
              translate('components.chat.knowledge.deleteForGood', 'Delete for good'),
              () => void change({ kind: 'delete', id })
            )}
            {button(cancel, () => setOpen(null))}
          </View>
        </>
      ) : (
        <View style={styles.actions}>
          {holds.length > 0 && status === 'active'
            ? button(
                translate('components.chat.knowledge.confirm', 'Still true'),
                decide('confirm')
              )
            : null}
          {status === 'active'
            ? null
            : button(translate('components.chat.knowledge.approve', 'Approve'), decide('approve'))}
          {button(translate('components.chat.knowledge.correct', 'Correct'), () => {
            setDraft(entry.text)
            setOpen('correct')
          })}
          {status === 'rejected'
            ? null
            : button(translate('components.chat.knowledge.reject', 'Reject'), decide('reject'))}
          {button(translate('components.chat.knowledge.delete', 'Delete'), () => setOpen('delete'))}
        </View>
      )}
      <EntryHistory key={revision} read={() => history(id)} />
    </View>
  )
}

const styles = themedStyleSheet(() => ({
  entry: {
    gap: spacing.xs,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    borderRadius: radii.card,
    padding: spacing.md
  },
  text: { fontSize: typography.bodySize, color: colors.textPrimary },
  meta: { fontSize: typography.metaSize, color: colors.textMuted },
  hold: { fontSize: typography.metaSize, color: colors.statusAmber },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, marginTop: spacing.xs },
  button: {
    minHeight: 44,
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    borderRadius: radii.button,
    paddingHorizontal: spacing.md
  },
  disabled: { opacity: 0.5 },
  history: { alignSelf: 'flex-start' },
  buttonText: { fontSize: typography.metaSize, fontWeight: '600', color: colors.textPrimary },
  input: {
    minHeight: 88,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    backgroundColor: colors.bgPanel,
    borderRadius: radii.input,
    padding: spacing.md,
    color: colors.textPrimary,
    fontSize: typography.bodySize
  }
}))
