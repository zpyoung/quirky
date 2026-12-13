import { useCallback, useEffect, useState } from 'react'
import { Text, View } from 'react-native'
import {
  MERCURY_LEARNING_UNAVAILABLE_VALUES,
  MERCURY_RETAINED_VALUES,
  mercuryLearningUnavailableText,
  type MercuryLearningUnavailable,
  type MercurySkillReviewOrigin
} from '../../../src/shared/mercury-learning'
import { NeedsYouButton } from '../needs-you/NeedsYouButton'
import { colors, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import type { RpcClient } from '../transport/rpc-client'
import { useMercuryLearningHost } from './bot-hosts'
import {
  mobileMercuryLearningStatus,
  mobileMercuryNoteForget,
  mobileMercuryNotesList,
  mobileMercurySkillDecide,
  mobileMercurySkillReview,
  mobileMercurySkillReviews
} from './mobile-mercury-learning-operations'

type Note = { id: string; text: string; origin: string }
type Review = {
  id: string
  revision: string
  skills: string[]
  stale: boolean
  origin: MercurySkillReviewOrigin
  sessionId: string | null
  changes: {
    files: { path: string; after: string | null; executable: boolean }[]
    requestedTools: string[]
  }[]
}

const ORIGIN_LABELS: Record<MercurySkillReviewOrigin, string> = {
  agent_authored: 'Drafted by the agent',
  user_taught: 'Drafted from what you taught',
  refined: 'A refinement of an existing skill',
  consolidation: 'Merged from existing skills',
  imported: 'Imported from another profile',
  operator: 'Proposed from Settings',
  settled: 'Already decided',
  unknown: 'Mercury didn’t record how this was proposed'
}

const RETAINED_LABELS: Record<(typeof MERCURY_RETAINED_VALUES)[number], string> = {
  session_transcripts: 'chat transcripts',
  session_exports: 'exported chats',
  session_search_index: 'the chat search index',
  native_profile_backups: 'Mercury profile backups'
}

function reasonText(reason: string): string {
  const known = MERCURY_LEARNING_UNAVAILABLE_VALUES.find(
    (value): value is MercuryLearningUnavailable => value === reason
  )
  return known ? mercuryLearningUnavailableText(known) : 'Unavailable.'
}

/**
 * A Mercury bot's notes about you and its pending skill reviews, from the phone: forget a note,
 * and approve or reject a review after reading its files. Opt-ins, edits, export and sharing stay
 * on the computer.
 */
export function MobileMercuryLearning({
  hostId,
  client,
  connected,
  botId
}: {
  hostId: string
  client: RpcClient | null
  connected: boolean
  botId: string
}) {
  const served = useMercuryLearningHost(hostId)
  const [unavailable, setUnavailable] = useState<string | null>(null)
  const [notes, setNotes] = useState<{ revision: number; entries: Note[] } | null>(null)
  const [reviews, setReviews] = useState<Review[]>([])
  const [confirming, setConfirming] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const target = { role: 'bot' as const, botId }

  const read = useCallback(async () => {
    if (client === null || !connected || !served) {
      return
    }
    const profile = { role: 'bot' as const, botId }
    try {
      const status = mobileMercuryLearningStatus.interpret(
        await mobileMercuryLearningStatus.request(client, { target: profile })
      )
      const notesState = status.features.notes
      if (notesState && !notesState.available) {
        setUnavailable(reasonText(notesState.reason))
        return
      }
      setUnavailable(null)
      setNotes(
        mobileMercuryNotesList.interpret(
          await mobileMercuryNotesList.request(client, {
            target: profile,
            scope: { target: 'user' }
          })
        )
      )
      const { reviews: listed } = mobileMercurySkillReviews.interpret(
        await mobileMercurySkillReviews.request(client, { target: profile })
      )
      const pending: Review[] = []
      for (const summary of listed.filter((review) => review.status === 'pending')) {
        pending.push(
          mobileMercurySkillReview.interpret(
            await mobileMercurySkillReview.request(client, {
              target: profile,
              proposalId: summary.id
            })
          )
        )
      }
      setReviews(pending)
    } catch (caught) {
      setMessage(caught instanceof Error ? caught.message : 'Could not read this bot’s memory.')
    }
  }, [botId, client, connected, served])

  useEffect(() => {
    void read()
  }, [read])

  if (!served || (notes === null && unavailable === null)) {
    return null
  }

  const run = async (work: () => Promise<void>) => {
    if (client === null || busy) {
      return
    }
    setBusy(true)
    setMessage(null)
    try {
      await work()
    } catch (caught) {
      setMessage(caught instanceof Error ? caught.message : 'Mercury refused that.')
    } finally {
      setBusy(false)
      void read()
    }
  }

  const forget = (note: Note) =>
    run(async () => {
      if (client === null || notes === null) {
        return
      }
      const result = mobileMercuryNoteForget.interpret(
        await mobileMercuryNoteForget.request(client, {
          target,
          scope: { target: 'user' },
          entryId: note.id,
          expectedRevision: notes.revision
        })
      )
      setConfirming(null)
      setMessage(`Forgotten. Still kept in ${result.retained.map(retainedLabel).join(', ')}.`)
    })

  const decide = (review: Review, approve: boolean) =>
    run(async () => {
      if (client === null) {
        return
      }
      await mobileMercurySkillDecide.request(client, {
        target,
        proposalId: review.id,
        expectedRevision: review.revision,
        approve
      })
    })

  return (
    <View style={styles.panel} testID="mobile-mercury-learning">
      <Text style={styles.heading}>Memory and skills</Text>
      {unavailable ? <Text style={styles.secondary}>{unavailable}</Text> : null}
      {notes?.entries.map((note) => (
        <View key={note.id} style={styles.item}>
          <Text style={styles.text}>{note.text}</Text>
          <Text style={styles.secondary}>
            {note.origin === 'agent'
              ? 'Saved by a chat'
              : note.origin === 'host'
                ? 'Added by you'
                : 'Origin unknown'}
          </Text>
          {confirming === note.id ? (
            <>
              <Text style={styles.secondary}>
                {`Mercury removes it and its own backups. Copies in ${MERCURY_RETAINED_VALUES.map(retainedLabel).join(', ')} stay until they are deleted.`}
              </Text>
              <NeedsYouButton
                label="Forget for good"
                tone="destructive"
                disabled={!connected || busy}
                onPress={() => void forget(note)}
              />
            </>
          ) : (
            <NeedsYouButton
              label="Forget…"
              disabled={!connected || busy}
              onPress={() => setConfirming(note.id)}
            />
          )}
        </View>
      ))}
      {reviews.map((review) => (
        <View key={review.id} style={styles.item} testID="mobile-mercury-skill-review">
          <Text style={styles.text}>{`Skill review: ${review.skills.join(', ')}`}</Text>
          <Text style={styles.secondary}>
            {review.sessionId
              ? `${ORIGIN_LABELS[review.origin]}, in chat ${review.sessionId}`
              : ORIGIN_LABELS[review.origin]}
          </Text>
          {review.changes.flatMap((change) =>
            change.files.map((file) => (
              <Text key={file.path} style={styles.code}>
                {`${file.path}${file.executable ? ' · not plain text' : ''}\n${file.after ?? '(removed)'}`}
              </Text>
            ))
          )}
          <Text style={styles.secondary}>
            {review.changes.some((change) => change.requestedTools.length > 0)
              ? 'SKILL.md asks for tool access. Approving grants none of it.'
              : 'Asks for no tool access.'}
          </Text>
          {review.stale ? (
            <Text style={styles.secondary}>
              The skill changed since this was proposed; it can’t be approved.
            </Text>
          ) : null}
          <View style={styles.actions}>
            <NeedsYouButton
              label="Reject"
              disabled={!connected || busy}
              onPress={() => void decide(review, false)}
            />
            <NeedsYouButton
              label="Approve"
              tone="primary"
              disabled={!connected || busy || review.stale}
              onPress={() => void decide(review, true)}
            />
          </View>
        </View>
      ))}
      {message ? (
        <Text accessibilityRole="alert" style={styles.secondary}>
          {message}
        </Text>
      ) : null}
    </View>
  )
}

function retainedLabel(kind: string): string {
  const known = MERCURY_RETAINED_VALUES.find(
    (value): value is (typeof MERCURY_RETAINED_VALUES)[number] => value === kind
  )
  return known ? RETAINED_LABELS[known] : kind
}

const styles = themedStyleSheet(() => ({
  panel: { gap: spacing.sm, padding: spacing.md, backgroundColor: colors.bgPanel },
  heading: { fontSize: typography.bodySize, fontWeight: '600', color: colors.textPrimary },
  item: { gap: spacing.xs },
  actions: { flexDirection: 'row', gap: spacing.sm },
  text: { fontSize: typography.bodySize, color: colors.textPrimary },
  code: {
    fontSize: typography.metaSize,
    fontFamily: typography.monoFamily,
    color: colors.textPrimary
  },
  secondary: { fontSize: typography.metaSize, color: colors.textSecondary }
}))
