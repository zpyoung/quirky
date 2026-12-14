import { describe, expect, it } from 'vitest'
import { stopAndConfirmChatTurns, type MercuryStoppableChat } from './mercury-chat-turn-stop'
import type { MercuryStoredAdmission } from './mercury-session-store'

type State = MercuryStoredAdmission['state']

// only the fields the stop reads matter; the rest keep the stored shape valid
function admission(submissionId: string, state: State): MercuryStoredAdmission {
  return {
    submissionId,
    textDigest: '0'.repeat(64),
    admissionId: `adm-${submissionId}`,
    state,
    outcome: null,
    authorityEpoch: 1,
    executionGeneration: 1,
    cursor: null,
    sentOn: null,
    unconfirmed: false,
    cancelRequested: false,
    updatedAt: 1
  }
}

/** A chat whose owner settles a canceled turn as `settleTo`, or refuses the cancel outright. */
function chat(
  states: Record<string, State>,
  owner: { settleTo?: State; refuse?: boolean }
): MercuryStoppableChat & { canceled: string[] } {
  const canceled: string[] = []
  return {
    canceled,
    admissions: () => Object.entries(states).map(([id, state]) => admission(id, state)),
    cancel: async (submissionId) => {
      canceled.push(submissionId)
      if (owner.refuse === true) {
        throw new Error('owner_unreachable')
      }
      if (owner.settleTo !== undefined) {
        states[submissionId] = owner.settleTo
      }
    }
  }
}

describe('stopping a chat’s turns for a taken-back grant', () => {
  it('reads idle when nothing is queued or running', async () => {
    const idle = chat({ done: 'terminal' }, { settleTo: 'terminal' })
    expect(await stopAndConfirmChatTurns(idle, 50)).toBe('idle')
    expect(idle.canceled).toEqual([])
  })

  it('stops every running and queued turn, and confirms once each settled', async () => {
    const settled = chat(
      { running: 'started', queued: 'queued', done: 'terminal' },
      { settleTo: 'terminal' }
    )
    expect(await stopAndConfirmChatTurns(settled, 1_000)).toBe('stopped')
    expect(settled.canceled.toSorted()).toEqual(['queued', 'running'])
  })

  it('reads unknown when a stop fails, a turn never settles, or the owner holds it as unknown', async () => {
    expect(await stopAndConfirmChatTurns(chat({ running: 'started' }, { refuse: true }), 50)).toBe(
      'unknown'
    )
    expect(await stopAndConfirmChatTurns(chat({ running: 'started' }, {}), 300)).toBe('unknown')
    expect(await stopAndConfirmChatTurns(chat({ held: 'unknown' }, {}), 300)).toBe('unknown')
  })
})
