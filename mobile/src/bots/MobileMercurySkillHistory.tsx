import { useCallback, useEffect, useState } from 'react'
import { Text, View } from 'react-native'
import type { MercuryProfileTarget } from '../../../src/shared/mercury-profiles'
import { NeedsYouButton } from '../needs-you/NeedsYouButton'
import { colors, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import type { RpcClient } from '../transport/rpc-client'
import { mobileBotsList, mobileMercuryProfilesList } from './mobile-bot-operations'
import {
  mobileMercurySkillHistory,
  mobileMercurySkillRestore,
  mobileMercurySkillShare
} from './mobile-mercury-learning-operations'

type History = {
  name: string
  current: number
  revisions: { revision: number; action: string; origin: string }[]
}
type Destination = { target: MercuryProfileTarget; label: string }

async function readDestinations(client: RpcClient, botId: string): Promise<Destination[]> {
  const { profiles } = mobileMercuryProfilesList.interpret(
    await mobileMercuryProfilesList.request(client, {})
  )
  const { bots } = mobileBotsList.interpret(await mobileBotsList.request(client, {}))
  return profiles.flatMap((profile): Destination[] => {
    if (profile.engine !== 'mercury') {
      return []
    }
    if (profile.role === 'avatar') {
      return [{ target: { role: 'avatar' }, label: 'The avatar' }]
    }
    if (profile.botId === null || profile.botId === botId) {
      return []
    }
    const id = profile.botId
    const name = bots.find((summary) => summary.bot.id === id)?.bot.name ?? 'A bot'
    return [{ target: { role: 'bot', botId: id }, label: name }]
  })
}

/**
 * One approved skill's revisions, from the phone. Restoring and sharing each propose a new review,
 * never a change: a restore lands here as a pending review, and a share arrives in the other
 * profile as one you approve there. Both name the revision read, so a skill that moved is refused.
 */
export function MobileMercurySkillHistory({
  client,
  connected,
  botId,
  name,
  canShare,
  done,
  close
}: {
  client: RpcClient | null
  connected: boolean
  botId: string
  name: string
  canShare: boolean
  done: (message: string) => void
  close: () => void
}) {
  const [history, setHistory] = useState<History | null>(null)
  const [destinations, setDestinations] = useState<Destination[]>([])
  const [message, setMessage] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const target = { role: 'bot' as const, botId }

  const read = useCallback(async () => {
    if (client === null || !connected) {
      return
    }
    try {
      setHistory(
        mobileMercurySkillHistory.interpret(
          await mobileMercurySkillHistory.request(client, {
            target: { role: 'bot', botId },
            name
          })
        )
      )
      setDestinations(canShare ? await readDestinations(client, botId) : [])
    } catch (caught) {
      setMessage(caught instanceof Error ? caught.message : 'Could not read this skill’s history.')
    }
  }, [botId, canShare, client, connected, name])

  useEffect(() => {
    void read()
  }, [read])

  const run = async (work: (client: RpcClient, history: History) => Promise<string>) => {
    if (client === null || history === null || busy) {
      return
    }
    setBusy(true)
    setMessage(null)
    try {
      done(await work(client, history))
    } catch (caught) {
      setMessage(caught instanceof Error ? caught.message : 'Mercury refused that.')
      void read()
    } finally {
      setBusy(false)
    }
  }

  const restore = (revision: number) =>
    run(async (client, shown) => {
      mobileMercurySkillRestore.interpret(
        await mobileMercurySkillRestore.request(client, { target, name: shown.name, revision })
      )
      return `Revision ${String(revision)} is proposed as a new review. Approve it to switch.`
    })

  const share = (destination: Destination) =>
    run(async (client, shown) => {
      mobileMercurySkillShare.interpret(
        await mobileMercurySkillShare.request(client, {
          source: target,
          destination: destination.target,
          name: shown.name,
          revision: shown.current
        })
      )
      return `Shared into ${destination.label} as a new review. It stays off there until you approve it.`
    })

  return (
    <View style={styles.panel} testID="mobile-mercury-skill-history">
      <Text style={styles.text}>{`${name} history`}</Text>
      <Text style={styles.secondary}>
        Restoring proposes the earlier revision as a new review; nothing changes until you approve
        it.
      </Text>
      {history?.revisions.map((entry) => (
        <View key={entry.revision} style={styles.row}>
          <Text style={styles.secondary}>
            {`Revision ${String(entry.revision)} · ${entry.action} · ${entry.origin}`}
          </Text>
          {entry.revision === history.current ? (
            <Text style={styles.secondary}>Current</Text>
          ) : (
            <NeedsYouButton
              label="Restore"
              disabled={!connected || busy}
              onPress={() => void restore(entry.revision)}
            />
          )}
        </View>
      ))}
      {history && destinations.length > 0 ? (
        <>
          <Text style={styles.secondary}>
            {`Share revision ${String(history.current)} into another profile. Only its text files go; no chats, keys or tool access. It arrives there as a review you approve separately.`}
          </Text>
          {destinations.map((destination) => (
            <NeedsYouButton
              key={destination.target.role === 'bot' ? `bot:${destination.target.botId}` : 'avatar'}
              label={`Share into ${destination.label}`}
              disabled={!connected || busy}
              onPress={() => void share(destination)}
            />
          ))}
        </>
      ) : null}
      {message ? (
        <Text accessibilityRole="alert" style={styles.secondary}>
          {message}
        </Text>
      ) : null}
      <NeedsYouButton label="Close" disabled={busy} onPress={close} />
    </View>
  )
}

const styles = themedStyleSheet(() => ({
  panel: { gap: spacing.xs },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  text: { fontSize: typography.bodySize, color: colors.textPrimary },
  secondary: { fontSize: typography.metaSize, color: colors.textSecondary }
}))
