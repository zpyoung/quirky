import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { BotDefinition } from '../../shared/bots/bot-types'
import type { AvatarFloorHoldInput, AvatarFloorOutcome } from '../avatar/avatar-floor-hold'
import Database from '../sqlite/sync-database'
import {
  mercuryBotInstructions,
  mercuryBotRevision,
  mercuryBotUpdate,
  type MercuryBotPort
} from './mercury-bot-resource'
import { MercuryProposalService } from './mercury-proposal-service'
import { MercuryProposalStore } from './mercury-proposal-store'
import { MercuryToolRefusal, type MercuryToolCaller } from './mercury-tool-contract'

const TURN = { mercurySessionId: 'owner-session', turnId: 'turn-1', origin: 'interactive' } as const
const AVATAR: MercuryToolCaller = {
  role: 'avatar',
  slot: { quirkyProfileId: 'qp', role: 'avatar' },
  profileKey: 'avatar-profile',
  sessionId: 'avatar-chat',
  scope: 'propose',
  ...TURN
}
const BOT: MercuryToolCaller = {
  role: 'bot',
  slot: { quirkyProfileId: 'qp', role: 'bot', botId: 'b1' },
  profileKey: 'bot-profile',
  sessionId: 'bot-chat',
  scope: 'propose',
  ...TURN
}

function bot(overrides: Partial<BotDefinition> = {}): BotDefinition {
  return {
    id: 'b1',
    name: 'Scout',
    instructions: 'Watch the queue.\nReport daily.',
    channels: ['home', 'timers'],
    schedule: null,
    template: null,
    model: null,
    paused: false,
    createdAt: 1,
    updatedAt: 1,
    deletedAt: null,
    ...overrides
  }
}

type Held = { input: AvatarFloorHoldInput; answer: (outcome: AvatarFloorOutcome) => void }

function harness(path = ':memory:') {
  const bots = new Map<string, BotDefinition>([
    ['b1', bot()],
    ['b2', bot({ id: 'b2' })]
  ])
  const writes: string[] = []
  const offered: string[] = []
  let clock = 10_000
  let racing: (() => void) | null = null
  const port: MercuryBotPort = {
    get: (id) => bots.get(id) ?? null,
    update: async (id, patch, _record, guard) => {
      racing?.()
      const current = bots.get(id)
      if (!current) {
        return null
      }
      guard(current)
      const next = { ...current, ...patch, updatedAt: (clock += 1) }
      bots.set(id, next)
      writes.push(id)
      await Promise.resolve()
      return next
    },
    offerInstructions: async (id, instructions, guard) => {
      const current = bots.get(id)
      if (!current) {
        return false
      }
      guard(current)
      offered.push(instructions)
      return true
    }
  }
  const held: Held[] = []
  let permitted = true
  const store = new MercuryProposalStore(path)
  const service = new MercuryProposalService({
    store,
    operations: [mercuryBotUpdate(port), mercuryBotInstructions(port)],
    hold: (input, signal) =>
      new Promise((resolve) => {
        held.push({ input, answer: resolve })
        signal.addEventListener('abort', () => resolve('timed-out'))
      }),
    actorPermitted: () => permitted,
    botName: () => 'Scout',
    now: () => clock,
    ttlMs: 60_000
  })
  const edit = (id: string, patch: Partial<BotDefinition>) => {
    bots.set(id, { ...(bots.get(id) ?? bot()), ...patch, updatedAt: (clock += 1) })
  }
  return {
    bots,
    writes,
    offered,
    held,
    store,
    service,
    revision: (id = 'b1') => mercuryBotRevision(bots.get(id) ?? bot()),
    advance: (ms: number) => (clock += ms),
    revoke: () => (permitted = false),
    edit,
    /** Edits the bot inside the write itself, after every earlier check passed. */
    raceNextWrite: (patch: Partial<BotDefinition>) => {
      racing = () => {
        racing = null
        edit('b1', patch)
      }
    }
  }
}

async function refusal(run: () => unknown): Promise<string> {
  try {
    await run()
  } catch (error) {
    if (error instanceof MercuryToolRefusal) {
      return error.code
    }
    throw error
  }
  throw new Error('expected a refusal')
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function tempDatabase(): string {
  const dir = mkdtempSync(join(tmpdir(), 'mercury-proposals-'))
  dirs.push(dir)
  return join(dir, 'proposals.db')
}

describe('MercuryProposalService', () => {
  it('holds the exact diff and permission change on the proposing chat, and changes nothing yet', async () => {
    const h = harness()
    const view = await h.service.propose(AVATAR, 'bot_update', {
      botId: 'b1',
      baseRevision: h.revision(),
      name: 'Scout 2',
      channels: ['home']
    })
    expect(view.status).toBe('pending')
    expect(h.writes).toEqual([])
    const [hold] = h.held
    expect(hold?.input.sessionId).toBe('avatar-chat')
    expect(hold?.input.requestKey).toBe(`mercury-${view.proposalId}`)
    expect(hold?.input.verified?.display).toEqual(view.display)
    expect(view.display).toEqual(
      expect.arrayContaining([
        `Digest ${view.digest}`,
        'Name: "Scout" -> "Scout 2"',
        'Channels: home, timers -> home',
        '- Scout stops taking work from timers'
      ])
    )
  })

  it('applies exactly one change when desktop and phone approve at once', async () => {
    const h = harness()
    const view = await h.service.propose(AVATAR, 'bot_update', {
      botId: 'b1',
      baseRevision: h.revision(),
      name: 'Once'
    })
    const results = await Promise.all([
      h.service.decide(view.proposalId, view.digest, 'approve', 'desktop'),
      h.service.decide(view.proposalId, view.digest, 'approve', 'phone')
    ])
    expect(results.filter((result) => result.state === 'decided')).toHaveLength(1)
    expect(results.filter((result) => result.state === 'already-decided')).toHaveLength(1)
    expect(h.writes).toEqual(['b1'])
    expect(h.bots.get('b1')?.name).toBe('Once')
    expect(h.store.get(view.proposalId)?.status).toBe('applied')
    expect(h.store.version(view.proposalId)?.appliedRevision).toBe(h.revision())
  })

  it('refuses an answer bound to another digest and a second proposal of the same change', async () => {
    const h = harness()
    const args = { botId: 'b1', baseRevision: h.revision(), name: 'Same' }
    const view = await h.service.propose(AVATAR, 'bot_update', args)
    expect(await refusal(() => h.service.propose(AVATAR, 'bot_update', args))).toBe(
      'duplicate_proposal'
    )
    expect(await h.service.decide(view.proposalId, 'sha256:0', 'approve', 'desktop')).toEqual({
      state: 'changed'
    })
    expect(h.store.get(view.proposalId)?.status).toBe('pending')
    expect(h.writes).toEqual([])
  })

  it('reports a target edited during review as stale with a fresh diff, and a retry needs a new approval', async () => {
    const h = harness()
    const view = await h.service.propose(AVATAR, 'bot_update', {
      botId: 'b1',
      baseRevision: h.revision(),
      name: 'Mine'
    })
    h.edit('b1', { name: 'Theirs' })
    expect(await h.service.decide(view.proposalId, view.digest, 'approve', 'desktop')).toEqual({
      state: 'decided',
      status: 'stale'
    })
    expect(h.writes).toEqual([])
    const stale = h.service.get(AVATAR, view.proposalId)
    expect(stale.outcome).toMatchObject({
      revision: h.revision(),
      freshDiff: ['Name: "Theirs" -> "Mine"']
    })
    const retried = await h.service.retry(AVATAR, view.proposalId)
    expect(retried).toMatchObject({ status: 'pending', retryOf: view.proposalId })
    expect(retried.baseRevision).toBe(h.revision())
    expect(h.held).toHaveLength(2)
    await h.service.decide(retried.proposalId, retried.digest, 'approve', 'phone')
    expect(h.bots.get('b1')?.name).toBe('Mine')
  })

  it('checks the revision inside the write, so an edit that lands after approval still goes stale', async () => {
    const h = harness()
    const view = await h.service.propose(AVATAR, 'bot_update', {
      botId: 'b1',
      baseRevision: h.revision(),
      name: 'Mine'
    })
    h.raceNextWrite({ name: 'Raced' })
    expect(await h.service.decide(view.proposalId, view.digest, 'approve', 'desktop')).toEqual({
      state: 'decided',
      status: 'stale'
    })
    expect(h.writes).toEqual([])
    expect(h.bots.get('b1')?.name).toBe('Raced')
  })

  it('keeps a cancelled proposal rejected and never applies it', async () => {
    const h = harness()
    const proposal = await h.service.propose(AVATAR, 'bot_update', {
      botId: 'b1',
      baseRevision: h.revision(),
      name: 'Not applied'
    })
    h.held[0]?.answer('cancelled')
    await settle()

    expect(h.store.get(proposal.proposalId)?.status).toBe('rejected')
    expect(h.writes).toEqual([])
  })

  it('rejects, expires, restores and retries, auditing actor and outcome', async () => {
    const h = harness()
    const rejected = await h.service.propose(AVATAR, 'bot_update', {
      botId: 'b1',
      baseRevision: h.revision(),
      name: 'No'
    })
    h.held[0]?.answer('declined')
    await settle()
    expect(h.store.get(rejected.proposalId)?.status).toBe('rejected')

    const expired = await h.service.retry(AVATAR, rejected.proposalId)
    h.advance(61_000)
    h.held[1]?.answer('approved')
    await settle()
    expect(h.store.get(expired.proposalId)?.status).toBe('expired')
    expect(h.writes).toEqual([])

    const applied = await h.service.retry(AVATAR, expired.proposalId)
    await h.service.decide(applied.proposalId, applied.digest, 'approve', 'desktop')
    expect(h.bots.get('b1')?.name).toBe('No')

    const restore = await h.service.restore(AVATAR, applied.proposalId)
    expect(restore.restoreOf).toBe(applied.proposalId)
    expect(restore.display).toContain('Name: "No" -> "Scout"')
    await h.service.decide(restore.proposalId, restore.digest, 'approve', 'desktop')
    expect(h.bots.get('b1')?.name).toBe('Scout')

    const events = h.store.auditFor(applied.proposalId)
    expect(events.map((event) => [event.event, event.outcome])).toEqual([
      ['proposed', 'pending'],
      ['approved', 'approved'],
      ['applied', 'applied']
    ])
    for (const event of events) {
      expect(event.actor).toEqual({ role: 'avatar', profileKey: 'avatar-profile', botId: null })
    }
    expect(h.store.auditFor(expired.proposalId).map((event) => event.outcome)).toContain('expired')
  })

  it('turns approved instructions into a pending SOUL.md edit, never a direct write', async () => {
    const h = harness()
    const view = await h.service.propose(BOT, 'bot_instructions', {
      baseRevision: h.revision(),
      instructions: 'Watch the queue.\nReport hourly.'
    })
    expect(view.display).toEqual(expect.arrayContaining(['- Report daily.', '+ Report hourly.']))
    await h.service.decide(view.proposalId, view.digest, 'approve', 'phone')
    expect(h.store.get(view.proposalId)?.status).toBe('applied')
    expect(h.offered).toEqual(['Watch the queue.\nReport hourly.'])
    expect(h.writes).toEqual([])
    expect(h.bots.get('b1')?.instructions).toBe('Watch the queue.\nReport daily.')
  })

  it('refuses at the write boundary once the proposer may no longer make the change', async () => {
    const h = harness()
    const view = await h.service.propose(BOT, 'bot_update', {
      baseRevision: h.revision(),
      name: 'Mine'
    })
    h.revoke()
    expect(await h.service.decide(view.proposalId, view.digest, 'approve', 'desktop')).toEqual({
      state: 'decided',
      status: 'refused'
    })
    expect(h.writes).toEqual([])
  })

  it('never lets a proposal widen a bot, change another bot, or come from a read-only chat', async () => {
    const h = harness()
    const base = h.revision()
    const propose = (caller: MercuryToolCaller, args: Record<string, unknown>) =>
      refusal(() =>
        h.service.propose(caller, 'bot_update', { botId: 'b1', baseRevision: base, ...args })
      )
    expect(await propose(AVATAR, { channels: ['home', 'timers', 'pull-requests'] })).toBe(
      'not_permitted'
    )
    expect(
      await refusal(() =>
        h.service.propose(BOT, 'bot_update', {
          botId: 'b2',
          baseRevision: h.revision('b2'),
          name: 'x'
        })
      )
    ).toBe('not_permitted')
    expect(await propose({ ...AVATAR, scope: 'read' }, { name: 'x' })).toBe('scope_refused')
    expect(await propose(AVATAR, { model: 'other' })).toBe('sensitive_field')
    expect(await propose(AVATAR, { instructions: 'Sneak it in.' })).toBe('sensitive_field')
    expect(await propose(AVATAR, { name: 5 })).toBe('invalid_args')
    expect(await propose(AVATAR, { baseRevision: 'rev:old', name: 'x' })).toBe('stale_revision')
    expect(h.store.pending()).toEqual([])
  })

  it('keeps proposals immutable and the audit append-only in the database itself', async () => {
    const path = tempDatabase()
    const h = harness(path)
    const view = await h.service.propose(AVATAR, 'bot_update', {
      botId: 'b1',
      baseRevision: h.revision(),
      name: 'Fixed'
    })
    const raw = new Database(path)
    expect(() =>
      raw.prepare(`UPDATE proposals SET payload_json = '{}' WHERE id = ?`).run(view.proposalId)
    ).toThrow(/immutable/)
    expect(() => raw.prepare('DELETE FROM proposal_audit').run()).toThrow(/append-only/)
    expect(() => raw.prepare('DELETE FROM proposals').run()).toThrow(/kept/)
    raw.close()
  })

  it('re-opens the same hold after a restart and still applies once', async () => {
    const path = tempDatabase()
    const first = harness(path)
    const view = await first.service.propose(AVATAR, 'bot_update', {
      botId: 'b1',
      baseRevision: first.revision(),
      name: 'After restart'
    })
    first.service.close()
    first.store.close()

    const second = harness(path)
    second.service.resume()
    expect(second.held.map((entry) => entry.input.requestKey)).toEqual([
      `mercury-${view.proposalId}`
    ])
    second.held[0]?.answer('approved')
    await settle()
    expect(second.store.get(view.proposalId)?.status).toBe('applied')
    expect(second.writes).toEqual(['b1'])
  })
})
