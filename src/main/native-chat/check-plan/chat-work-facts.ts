// What this host's own records say about the work of one chat, for a reader that joins it with what
// became of the work. It adds no judgement, and reads a chat that nobody has open.

import type { ChatReviewNotice } from '../../../shared/native-chat-review'
import type { HarnessBridgeRecords } from '../../pi/harness-bridge/harness-bridge-records'
import { harnessStarts, type HarnessStart } from '../../pi/harness-bridge/harness-start-record'
import type { JournalHostDatabase } from '../agent-session-journal/journal-host-database'
import { readJournalSessionPosition } from '../agent-session-journal/journal-row-table'
import { storedReviewNotices } from '../agent-session-timeline/stored-review-notices'
import { storedTurnEnds, type StoredTurnEnd } from '../agent-session-timeline/stored-turn-ends'
import {
  CLAIMS_PER_CHAT,
  type CheckPlanRecords,
  type StoredClaim,
  type StoredClaimUpdate,
  type StoredCorrection
} from './check-plan-records'

export type FollowedClaim = { claim: StoredClaim; updates: StoredClaimUpdate[] }

export type ChatWorkFacts = {
  claims: {
    kept: number
    /** False once older ones may have been dropped, and then `first` isn't the chat's first. */
    isWhole: boolean
    first: FollowedClaim | null
    newest: FollowedClaim | null
  }
  corrections: StoredCorrection[]
  starts: HarnessStart[]
  reviews: ChatReviewNotice[]
  /** Oldest first. */
  turnEnds: StoredTurnEnd[]
}

export type ReadChatWorkFacts = {
  /** Null while the chat database can't say, which isn't the same as a chat without work. */
  of: (sessionId: string) => ChatWorkFacts | null
  /** Changes whenever `of` could say something else, and costs far less. */
  revision: (sessionId: string) => string | null
}

export function createChatWorkFacts(
  database: () => JournalHostDatabase,
  { records }: { records: CheckPlanRecords },
  harness: HarnessBridgeRecords
): ReadChatWorkFacts {
  const openDatabase = () => {
    const host = database()
    return host.readOnly || host.isClosed ? null : host.db
  }
  const of = (sessionId: string): ChatWorkFacts | null => {
    const db = openDatabase()
    if (!db) {
      return null
    }
    const follow = (id: string | undefined): FollowedClaim | null => {
      const claim = id === undefined ? null : records.claim(sessionId, id)
      return claim && { claim, updates: records.claimUpdates(sessionId, claim.id) }
    }
    const ids = records.claimIds(sessionId)
    return {
      claims: {
        kept: ids.length,
        isWhole: ids.length < CLAIMS_PER_CHAT,
        first: follow(ids[0]),
        newest: follow(ids.at(-1))
      },
      corrections: records.corrections(sessionId),
      starts: harnessStarts(harness, sessionId),
      reviews: storedReviewNotices(db, sessionId),
      turnEnds: storedTurnEnds(db, sessionId)
    }
  }
  return {
    of,
    revision: (sessionId) => {
      const db = openDatabase()
      return (
        db &&
        JSON.stringify([
          readJournalSessionPosition(db, sessionId),
          records.claimIds(sessionId).at(-1) ?? null,
          records.claimUpdateCount(sessionId),
          records.corrections(sessionId).map(({ operationId, state }) => [operationId, state]),
          harnessStarts(harness, sessionId).length
        ])
      )
    }
  }
}
