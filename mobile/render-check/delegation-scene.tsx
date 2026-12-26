import { useState } from 'react'
import { View } from 'react-native'
import type { AgentJournalPeerCardItem } from '../../src/shared/consult/consult-journal-items'
import type { NativeChatMessage } from '../../src/shared/native-chat-types'
import type { MobileConsultOutcome } from '../src/session/mobile-native-chat-consult-actions'
import {
  MobileNativeChatConsultContext,
  type MobileNativeChatConsult
} from '../src/session/mobile-native-chat-consult-context'
import { MobileNativeChatPeerCardRow } from '../src/session/MobileNativeChatPeerCardRow'
import { MobileNativeChatPeerSessionBanner } from '../src/session/MobileNativeChatPeerSessionBanner'

const NARROW = 320
const MINUTE = 60_000

type CardId = 'answered' | 'working'

function cardsAt(now: number): Record<CardId, AgentJournalPeerCardItem> {
  const card = {
    kind: 'peer-card',
    consultId: 'delegation-1',
    askedBy: 'lead',
    askedByLabel: 'Pi-Bolt',
    debate: null,
    activity: null,
    failure: null,
    modelChangedFrom: null,
    startedAt: now - 2 * MINUTE
  } as const
  const specialist = { agent: 'pi-bolt', model: 'example/large', effort: 'medium' } as const
  return {
    answered: {
      ...card,
      peerSessionId: 'specialist-1',
      peer: {
        ...specialist,
        name: 'Investigate: The retry limit',
        color: 'peer-2',
        harnessVersion: null
      },
      brief: 'Where is the retry limit?',
      state: 'replied',
      reply: 'It stops after three attempts.',
      usage: { inputTokens: 1_100, outputTokens: 140, costUsd: 0.08 },
      finishedAt: now - MINUTE
    },
    working: {
      ...card,
      peerSessionId: 'specialist-2',
      peerKey: 'task:investigate-2',
      peer: {
        ...specialist,
        name: 'Investigate: The import queue',
        color: 'peer-5',
        harnessVersion: null
      },
      brief: 'What holds the import queue up?',
      state: 'running',
      reply: null,
      usage: null,
      finishedAt: null
    }
  }
}

const accepted = async (): Promise<MobileConsultOutcome> => ({ status: 'accepted' })

const messageOf = (id: CardId): NativeChatMessage => ({
  id,
  role: 'system',
  source: 'transcript',
  timestamp: null,
  blocks: []
})

/** The real cards of two delegated tasks, one of which is stopped, and what a specialist's own chat
 *  shows in place of its composer. */
export function DelegationScene() {
  const [cards, setCards] = useState(() => cardsAt(Date.now()))
  const [consult] = useState((): MobileNativeChatConsult => {
    const stopPeer = async () => {
      setCards(({ working: { peerKey: _over, ...working }, ...others }) => ({
        ...others,
        working: {
          ...working,
          state: 'incomplete',
          reply: 'The queue starts one import at a time.',
          failure: { reason: 'stopped', detail: 'Stopped.', resetsAt: null },
          usage: { inputTokens: 400, outputTokens: 60, costUsd: 0.04 },
          finishedAt: Date.now()
        }
      }))
      return accepted()
    }
    return {
      actions: {
        ownerSend: accepted,
        debateStart: accepted,
        retry: accepted,
        stopPeer,
        startFresh: accepted,
        markOpen: accepted,
        resolve: accepted,
        continueToLead: accepted,
        debateControl: accepted,
        destinations: async () => [],
        exportDebate: accepted
      },
      leadLabel: 'Pi-Bolt',
      openPeerSession: () => undefined,
      openDebateExport: () => undefined,
      reportError: () => undefined
    }
  })
  return (
    <MobileNativeChatConsultContext.Provider value={consult}>
      <View style={{ width: NARROW, maxWidth: '100%', padding: 12, gap: 24 }}>
        {(['answered', 'working'] as const).map((id) => (
          <MobileNativeChatPeerCardRow
            key={id}
            message={messageOf(id)}
            item={{ itemId: id, revision: 1, sequence: 1, observedAt: 1, body: cards[id] }}
            continueToLead={false}
          />
        ))}
        <MobileNativeChatPeerSessionBanner
          peer={{
            leadSessionId: 'lead',
            name: 'Investigate: The import queue',
            peerKey: 'task:investigate-2',
            retired: cards.working.state !== 'running',
            delegated: true
          }}
        />
      </View>
    </MobileNativeChatConsultContext.Provider>
  )
}
