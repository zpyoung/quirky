import { describe, expect, it } from 'vitest'
import type { MercuryProfileBlock } from '../../shared/mercury-profiles'
import {
  botDispatchOrigin,
  mercuryAdmitsTrigger,
  mercuryBlocksToolFree,
  mercuryOwnerHomeStartable,
  type BotMercuryPort
} from './bot-mercury-admission'
import type { BotTrigger } from './bot-trigger-queue'

function port(
  engine: 'claude' | 'mercury',
  blocked: MercuryProfileBlock | null = null,
  ready = false
) {
  const refused: string[] = []
  const mercury: BotMercuryPort = {
    engine: () => engine,
    blocked: () => blocked,
    unattendedReady: () => ready,
    refused: (_botId, reason) => refused.push(reason)
  }
  return { mercury, refused }
}

const trigger = (patch: Partial<BotTrigger>): BotTrigger => ({
  botId: 'bot-1',
  kind: 'home',
  text: 'hello',
  title: 'Home',
  askedBy: 'owner',
  ...patch
})

describe('mercuryAdmitsTrigger', () => {
  const sent = [
    trigger({}),
    trigger({ kind: 'timer', askedBy: 'timer' }),
    trigger({ kind: 'pull-request', askedBy: 'pull-request' }),
    trigger({ kind: 'avatar', askedBy: 'avatar' }),
    trigger({ kind: 'home', askedBy: 'avatar' })
  ]

  it("refuses every delivery, even an owner-asked one, until the profile's spending is metered", () => {
    const { mercury, refused } = port('mercury')
    for (const delivery of sent) {
      expect(mercuryAdmitsTrigger(mercury, delivery)).toBe(false)
    }
    expect(refused).toEqual(Array(sent.length).fill('unattended-unmetered'))
  })

  it('admits them on a profile that may spend without you', () => {
    const { mercury, refused } = port('mercury', null, true)
    for (const delivery of sent) {
      expect(mercuryAdmitsTrigger(mercury, delivery)).toBe(true)
    }
    expect(refused).toEqual([])
  })

  it('refuses even your own turn while the profile is blocked, naming why', () => {
    const { mercury, refused } = port('mercury', 'credential-rejected', true)
    expect(mercuryAdmitsTrigger(mercury, trigger({}))).toBe(false)
    expect(refused).toEqual(['credential-rejected'])
  })

  it('leaves Claude bots and hosts without Mercury profiles untouched', () => {
    const { mercury, refused } = port('claude', 'runtime-unavailable')
    expect(mercuryAdmitsTrigger(mercury, trigger({ kind: 'timer', askedBy: 'timer' }))).toBe(true)
    expect(mercuryAdmitsTrigger(undefined, trigger({ kind: 'timer', askedBy: 'timer' }))).toBe(true)
    expect(refused).toEqual([])
  })
})

describe('mercuryBlocksToolFree', () => {
  it("blocks a Mercury bot's tidy-up and logs the refusal, leaving Claude bots alone", () => {
    const onMercury = port('mercury')
    expect(mercuryBlocksToolFree(onMercury.mercury, 'bot-1')).toBe('mercury-unmetered')
    expect(onMercury.refused).toEqual(['unattended-unmetered'])
    const onClaude = port('claude')
    expect(mercuryBlocksToolFree(onClaude.mercury, 'bot-1')).toBeNull()
    expect(mercuryBlocksToolFree(undefined, 'bot-1')).toBeNull()
    expect(onClaude.refused).toEqual([])
    expect(mercuryBlocksToolFree(port('mercury', null, true).mercury, 'bot-1')).toBeNull()
  })
})

describe('who a bot delivery is from', () => {
  it("is Quirky's work even when the owner asked, charged to the assignment attempt it carries", () => {
    const assignment = { assignmentId: 'asg-1', budgetRef: 'usd-micros:250000', attempt: 2 }
    expect(botDispatchOrigin(trigger({ askedBy: 'owner', assignment }))).toEqual({
      kind: 'unattended',
      actor: 'bot:bot-1',
      reason: 'home',
      ...assignment
    })
    // a wake queued before attempts were carried names none, so it acts on no assignment
    expect(
      botDispatchOrigin(
        trigger({ assignment: { assignmentId: 'asg-1', budgetRef: 'usd-micros:250000' } })
      )
    ).toMatchObject({ assignmentId: 'asg-1', attempt: null })
    expect(botDispatchOrigin(trigger({ kind: 'timer' }))).toMatchObject({
      kind: 'unattended',
      assignmentId: null,
      budgetRef: null,
      attempt: null
    })
  })

  it('lets you start a Home only on a ready Mercury profile', () => {
    expect(mercuryOwnerHomeStartable(port('mercury').mercury, 'bot-1')).toBe(true)
    expect(mercuryOwnerHomeStartable(port('mercury', 'runtime-unavailable').mercury, 'bot-1')).toBe(
      false
    )
    expect(mercuryOwnerHomeStartable(port('claude').mercury, 'bot-1')).toBe(false)
    expect(mercuryOwnerHomeStartable(undefined, 'bot-1')).toBe(false)
  })
})
