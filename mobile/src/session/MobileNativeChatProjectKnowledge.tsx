import { useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import {
  knowledgeProblemWords,
  offWords
} from '../../../src/shared/project-knowledge/knowledge-provenance-words'
import { inReviewOrder } from '../../../src/shared/project-knowledge/project-knowledge'
import { BottomDrawer } from '../components/BottomDrawer'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { colors, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import { MobileProjectKnowledgeEntry } from './MobileProjectKnowledgeEntry'
import {
  useMobileProjectKnowledge,
  type MobileKnowledgeSource
} from './use-mobile-project-knowledge'

/** Opens what the chat's project has learned. It is there where an agent takes knowledge, and where
 *  the module was turned off but left entries to read or delete. */
export function MobileNativeChatProjectKnowledge({
  source,
  busy
}: {
  source: MobileKnowledgeSource
  busy: boolean
}): React.JSX.Element | null {
  useMobileColorScheme()
  const translate = useMobileTranslation()
  const { inspection, changing, problem, change, history } = useMobileProjectKnowledge(source, busy)
  const [open, setOpen] = useState(false)
  const standing = inspection?.standing
  const isUnused =
    standing?.state === 'off' &&
    standing.reason === 'turned-off' &&
    inspection?.entries.length === 0
  // Open, it stays: the last entry may just have been deleted in it.
  if (!inspection?.project || standing?.state === 'unsupported' || (isUnused && !open)) {
    return null
  }
  const title = translate('components.chat.knowledge.title', 'Project knowledge')
  const waiting = inspection.entries.filter(({ use }) => use === 'waiting').length
  const off = offWords(translate, inspection)
  const entries = inReviewOrder(inspection.entries)
  return (
    <>
      <Pressable accessibilityRole="button" onPress={() => setOpen(true)} style={styles.open}>
        <Text style={styles.label}>
          {waiting > 0
            ? translate(
                'session.chat.knowledge.toReview',
                'Project knowledge · {{number}} to review',
                { number: waiting }
              )
            : title}
        </Text>
      </Pressable>
      <BottomDrawer visible={open} onClose={() => setOpen(false)}>
        <View style={styles.sheet}>
          <Text accessibilityRole="header" style={styles.title}>
            {title}
          </Text>
          <Text style={styles.muted}>
            {translate(
              'components.chat.knowledge.description',
              'What chats on {{project}} established. The few entries about this chat’s work are sent after your pins.',
              { project: inspection.project.name }
            )}
          </Text>
          {off ? <Text style={styles.warning}>{off}</Text> : null}
          {problem ? (
            <Text accessibilityRole="alert" style={styles.problem}>
              {knowledgeProblemWords(translate, problem)}
            </Text>
          ) : null}
          {entries.length === 0 ? (
            <Text style={styles.muted}>
              {translate(
                'session.chat.knowledge.empty',
                'Nothing yet. The agent can propose entries for you to approve.'
              )}
            </Text>
          ) : (
            entries.map((entry) => (
              <MobileProjectKnowledgeEntry
                key={entry.id}
                entry={entry}
                entries={entries}
                changing={changing}
                change={change}
                history={history}
              />
            ))
          )}
        </View>
      </BottomDrawer>
    </>
  )
}

const styles = themedStyleSheet(() => ({
  open: {
    minHeight: 44,
    justifyContent: 'center',
    alignSelf: 'flex-start',
    paddingHorizontal: spacing.sm
  },
  label: { fontSize: typography.metaSize, color: colors.textPrimary },
  sheet: { gap: spacing.md },
  title: { fontSize: typography.bodySize, fontWeight: '700', color: colors.textPrimary },
  muted: { fontSize: typography.metaSize, color: colors.textMuted },
  warning: { fontSize: typography.metaSize, color: colors.statusAmber },
  problem: { fontSize: typography.metaSize, color: colors.statusRed }
}))
