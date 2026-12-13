import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mercuryDispatchOrigins } from '../mercury/mercury-dispatch-origins'
import type { MercuryProfileSlot } from '../mercury/mercury-profile-registry'
import { MercuryTurnBusyError } from '../mercury/mercury-spend-gate'
import type { MercurySubmissionSpend } from '../mercury/mercury-spend-turn'
import { openMercuryDispatchSpend } from './mercury-supervisor-dispatch-spend'

// the host journal is only read to map a queued card's hand-off id back to the id it was queued as
const submissions: { clientMessageId: string; queuedMessageId?: string }[] = []
vi.mock('../native-chat/agent-session-wire/structured-agent-session-registry', () => ({
  getStructuredAgentSessionHost: () => ({
    conversationJournal: async () => ({ submissions: () => submissions })
  })
}))

const BOT: MercuryProfileSlot = { quirkyProfileId: 'q1', role: 'bot', botId: 'one' }
const spend: MercurySubmissionSpend = {
  authorize: () => ({ token: null }),
  admitted: () => {},
  close: () => {}
}

function profiles(busy = false) {
  const opened: string[] = []
  const service = {
    openOwnerTurn: (_slot: MercuryProfileSlot, key: string) => {
      if (busy) {
        throw new MercuryTurnBusyError()
      }
      opened.push(`owner:${key}`)
      return spend
    },
    openUnattendedTurn: (
      _slot: MercuryProfileSlot,
      key: string,
      budget: { capMicros: number | null }
    ) => {
      opened.push(`unattended:${key}:${budget.capMicros}`)
      return spend
    }
  }
  return { service, opened }
}

const unattended = (actor: string, budgetRef: string | null = null) => ({
  kind: 'unattended' as const,
  actor,
  reason: 'timer',
  assignmentId: null,
  budgetRef
})

beforeEach(() => {
  submissions.splice(0)
})

describe('openMercuryDispatchSpend', () => {
  it('refuses a message nobody in Quirky marked, and a replay of one it already took', async () => {
    const { service, opened } = profiles()
    expect(await openMercuryDispatchSpend(service, BOT, 's1', 'msg-unknown')).toMatchObject({
      ok: false,
      busy: false
    })
    mercuryDispatchOrigins.mark('msg-1', { kind: 'owner' })
    expect((await openMercuryDispatchSpend(service, BOT, 's1', 'msg-1')).ok).toBe(true)
    expect((await openMercuryDispatchSpend(service, BOT, 's1', 'msg-1')).ok).toBe(false)
    expect(opened).toEqual(['owner:msg-1'])
  })

  it("meters Quirky's work for this profile only, at the budget it carries", async () => {
    const { service, opened } = profiles()
    mercuryDispatchOrigins.mark('w-1', unattended('bot:other'))
    mercuryDispatchOrigins.mark('w-2', unattended('bot:one', 'usd-micros:not-a-number'))
    mercuryDispatchOrigins.mark('w-3', unattended('bot:one', 'usd-micros:250000'))
    expect((await openMercuryDispatchSpend(service, BOT, 's1', 'w-1')).ok).toBe(false)
    expect((await openMercuryDispatchSpend(service, BOT, 's1', 'w-2')).ok).toBe(false)
    // the opened turn hands back the mark it took, so nothing downstream takes it a second time
    expect(await openMercuryDispatchSpend(service, BOT, 's1', 'w-3')).toMatchObject({
      ok: true,
      origin: unattended('bot:one', 'usd-micros:250000')
    })
    expect(opened).toEqual(['unattended:w-3:250000'])
  })

  it('finds your mark on a queued card that goes out under a fresh id', async () => {
    const { service, opened } = profiles()
    mercuryDispatchOrigins.mark('queued-1', { kind: 'owner' })
    submissions.push({ clientMessageId: 'handoff-1', queuedMessageId: 'queued-1' })
    expect((await openMercuryDispatchSpend(service, BOT, 's1', 'handoff-1')).ok).toBe(true)
    expect(opened).toEqual(['owner:handoff-1'])
  })

  it('reports a busy profile so the send is retried rather than failed', async () => {
    const { service } = profiles(true)
    mercuryDispatchOrigins.mark('msg-busy', { kind: 'owner' })
    expect(await openMercuryDispatchSpend(service, BOT, 's1', 'msg-busy')).toMatchObject({
      ok: false,
      busy: true
    })
  })
})
