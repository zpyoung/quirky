import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MERCURY_ORIGIN_TTL_MS } from '../mercury/mercury-dispatch-origin-store'
import {
  mercuryDispatchOrigins,
  type MercuryDispatchOrigin
} from '../mercury/mercury-dispatch-origins'
import type { MercuryProfileSlot } from '../mercury/mercury-profile-registry'
import { MercuryTurnBusyError } from '../mercury/mercury-spend-gate'
import { MercurySpendLedger } from '../mercury/mercury-spend-ledger'
import type { MercurySubmissionSpend } from '../mercury/mercury-spend-turn'
import { mercuryOriginProfile, openMercuryDispatchSpend } from './mercury-supervisor-dispatch-spend'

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
const clock = { now: 1_000_000 }
const profile = { generation: 0 }
const opened: MercurySpendLedger[] = []
let directory = ''

/** What the profile registry says about the bot's profile now; a reset bumps the generation. */
const identity = {
  ref: () => ({
    executionHostId: 'local',
    quirkyProfileId: 'q1',
    role: 'bot' as const,
    botId: 'one',
    ...(profile.generation > 0 ? { storeGeneration: profile.generation } : {})
  }),
  record: () => ({ storeGeneration: profile.generation })
}

/** One Quirky process's spending record on the shared folder; a second one is a restart. */
function processOnRecord(): void {
  const ledger = new MercurySpendLedger({ directory, now: () => clock.now })
  ledger.heartbeat()
  opened.push(ledger)
  mercuryDispatchOrigins.bind({
    store: () => ledger.origins,
    profileOf: (sessionId) => (sessionId === 's1' ? mercuryOriginProfile(identity, BOT) : null)
  })
}

function profiles(options: { busy?: boolean; unattended?: boolean } = {}) {
  const turns: string[] = []
  const service = {
    ...identity,
    openOwnerTurn: (_slot: MercuryProfileSlot, key: string) => {
      if (options.busy) {
        throw new MercuryTurnBusyError()
      }
      turns.push(`owner:${key}`)
      return spend
    },
    openUnattendedTurn: (
      _slot: MercuryProfileSlot,
      key: string,
      budget: { capMicros: number | null }
    ) => {
      if (options.unattended === false) {
        throw new Error('This bot may not spend without you.')
      }
      turns.push(`unattended:${key}:${budget.capMicros}`)
      return spend
    }
  }
  return { service, turns }
}

const body = (text: string) => ({ blocks: [{ type: 'text' as const, text }] })

function mark(messageId: string, origin: MercuryDispatchOrigin, text = 'Check the queue'): void {
  mercuryDispatchOrigins.mark({ sessionId: 's1', messageId, body: body(text) }, origin)
}

function open(
  service: ReturnType<typeof profiles>['service'],
  clientMessageId: string,
  text = 'Check the queue'
) {
  return openMercuryDispatchSpend(service, BOT, 's1', clientMessageId, body(text))
}

const OWNER = { kind: 'owner' } as const
const unattended = (
  actor: string,
  budgetRef: string | null = null,
  assignmentId: string | null = null
) => ({ kind: 'unattended' as const, actor, reason: 'timer', assignmentId, budgetRef })

beforeEach(() => {
  submissions.splice(0)
  clock.now = 1_000_000
  profile.generation = 0
  directory = mkdtempSync(join(tmpdir(), 'mercury-origins-'))
  processOnRecord()
})

afterEach(() => {
  mercuryDispatchOrigins.bind(null)
  mercuryDispatchOrigins.bindAssignments(null)
  for (const ledger of opened.splice(0)) {
    ledger.release()
  }
})

describe('openMercuryDispatchSpend', () => {
  it('refuses a message nobody in Quirky marked, and a replay of one it already took', async () => {
    const { service, turns } = profiles()
    expect(await open(service, 'msg-unknown')).toMatchObject({ ok: false, busy: false })
    mark('msg-1', OWNER)
    expect((await open(service, 'msg-1')).ok).toBe(true)
    expect(await open(service, 'msg-1')).toMatchObject({
      ok: false,
      reason: expect.stringContaining("won't send it twice")
    })
    expect(turns).toEqual(['owner:msg-1'])
  })

  it("meters Quirky's work for this profile only, at the budget it carries", async () => {
    const { service, turns } = profiles()
    mark('w-1', unattended('bot:other'))
    mark('w-2', unattended('bot:one', 'usd-micros:not-a-number'))
    mark('w-3', unattended('bot:one', 'usd-micros:250000'))
    expect((await open(service, 'w-1')).ok).toBe(false)
    expect((await open(service, 'w-2')).ok).toBe(false)
    // the opened turn hands back the mark it took, so nothing downstream takes it a second time
    expect(await open(service, 'w-3')).toMatchObject({
      ok: true,
      origin: unattended('bot:one', 'usd-micros:250000')
    })
    expect(turns).toEqual(['unattended:w-3:250000'])
  })

  it('finds the mark of a queued card that goes out under a fresh id', async () => {
    const { service, turns } = profiles()
    mark('queued-1', OWNER)
    submissions.push({ clientMessageId: 'handoff-1', queuedMessageId: 'queued-1' })
    expect((await open(service, 'handoff-1')).ok).toBe(true)
    expect(turns).toEqual(['owner:handoff-1'])
  })

  it('reports a busy profile and keeps the mark, so the retried send still runs', async () => {
    mark('msg-busy', OWNER)
    expect(await open(profiles({ busy: true }).service, 'msg-busy')).toMatchObject({
      ok: false,
      busy: true
    })
    expect((await open(profiles().service, 'msg-busy')).ok).toBe(true)
  })

  it('gives a mark back only for a hand-over that sent nothing', async () => {
    const { service, turns } = profiles()
    mark('msg-1', OWNER)
    const first = await open(service, 'msg-1')
    expect(first.ok).toBe(true)
    if (first.ok) {
      first.release()
    }
    expect((await open(service, 'msg-1')).ok).toBe(true)
    expect(turns).toEqual(['owner:msg-1', 'owner:msg-1'])
  })

  it('runs a card queued before a restart as whoever sent it, against limits read now', async () => {
    mark('card-mine', OWNER)
    mark('card-bot', unattended('bot:one'))
    processOnRecord()
    submissions.push({ clientMessageId: 'handoff-mine', queuedMessageId: 'card-mine' })
    submissions.push({ clientMessageId: 'handoff-bot', queuedMessageId: 'card-bot' })

    const { service, turns } = profiles()
    expect(await open(service, 'handoff-mine')).toMatchObject({ ok: true, origin: OWNER })
    // the bot's opt-in was turned off while Quirky was closed: refused, and kept for later
    expect(await open(profiles({ unattended: false }).service, 'handoff-bot')).toMatchObject({
      ok: false,
      reason: 'This bot may not spend without you.'
    })
    expect(await open(service, 'handoff-bot')).toMatchObject({
      ok: true,
      origin: unattended('bot:one')
    })
    expect(turns).toEqual(['owner:handoff-mine', 'unattended:handoff-bot:null'])
  })

  it('never sends a message an earlier process took, even when it is marked again', async () => {
    const { service, turns } = profiles()
    mark('msg-1', OWNER)
    expect((await open(service, 'msg-1')).ok).toBe(true)
    processOnRecord()
    mark('msg-1', OWNER)
    submissions.push({ clientMessageId: 'handoff-1', queuedMessageId: 'msg-1' })

    expect(await open(service, 'handoff-1')).toMatchObject({
      ok: false,
      reason: expect.stringContaining("won't send it twice")
    })
    expect(turns).toEqual(['owner:msg-1'])
  })

  it('refuses text nobody vouched for, a reset profile and a mark past its expiry', async () => {
    const { service, turns } = profiles()
    mark('edited', unattended('bot:one'), 'First draft')
    expect(await open(service, 'edited', 'Second draft')).toMatchObject({
      ok: false,
      reason: expect.stringContaining('changed after')
    })
    // your edit marks the new text as yours
    mark('edited', OWNER, 'Second draft')
    expect(await open(service, 'edited', 'Second draft')).toMatchObject({
      ok: true,
      origin: OWNER
    })

    mark('before-reset', OWNER)
    profile.generation = 1
    processOnRecord()
    expect(await open(service, 'before-reset')).toMatchObject({
      ok: false,
      reason: expect.stringContaining('reset')
    })

    mark('stale', OWNER)
    clock.now += MERCURY_ORIGIN_TTL_MS + 1
    expect(await open(service, 'stale')).toMatchObject({
      ok: false,
      reason: expect.stringContaining('too long')
    })
    expect(turns).toEqual(['owner:edited'])
  })

  it("runs an assignment's work after a restart only while the assignment may spend", async () => {
    const { service, turns } = profiles()
    mark('same-process', unattended('bot:one', null, 'asg-1'))
    expect((await open(service, 'same-process')).ok).toBe(true)

    mark('recovered', unattended('bot:one', null, 'asg-1'))
    processOnRecord()
    expect(await open(service, 'recovered')).toMatchObject({
      ok: false,
      reason: expect.stringContaining('assignment')
    })
    mercuryDispatchOrigins.bindAssignments(() => false)
    expect((await open(service, 'recovered')).ok).toBe(false)
    mercuryDispatchOrigins.bindAssignments((id) => id === 'asg-1')
    expect((await open(service, 'recovered')).ok).toBe(true)
    expect(turns).toEqual(['unattended:same-process:null', 'unattended:recovered:null'])
  })

  it('refuses everything while the record of who sent what is unavailable', async () => {
    const { service, turns } = profiles()
    mark('msg-1', OWNER)
    mercuryDispatchOrigins.bind(null)
    expect(await open(service, 'msg-1')).toMatchObject({
      ok: false,
      reason: expect.stringContaining("can't read")
    })
    expect(turns).toEqual([])
  })
})
