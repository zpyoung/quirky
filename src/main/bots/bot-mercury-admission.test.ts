import { describe, expect, it } from 'vitest'
import type { MercuryProfileBlock } from '../../shared/mercury-profiles'
import {
  mercuryAdmitsTrigger,
  mercuryBlocksToolFree,
  type BotMercuryPort
} from './bot-mercury-admission'
import type { BotTrigger } from './bot-trigger-queue'

function port(engine: 'claude' | 'mercury', blocked: MercuryProfileBlock | null = null) {
  const refused: string[] = []
  const mercury: BotMercuryPort = {
    engine: () => engine,
    blocked: () => blocked,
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
  it('admits only a Home turn you started on a ready Mercury bot', () => {
    const { mercury, refused } = port('mercury')
    expect(mercuryAdmitsTrigger(mercury, trigger({}))).toBe(true)
    for (const unattended of [
      trigger({ kind: 'timer', askedBy: 'timer' }),
      trigger({ kind: 'pull-request', askedBy: 'pull-request' }),
      trigger({ kind: 'avatar', askedBy: 'avatar' }),
      trigger({ kind: 'home', askedBy: 'avatar' })
    ]) {
      expect(mercuryAdmitsTrigger(mercury, unattended)).toBe(false)
    }
    expect(refused).toEqual(Array(4).fill('unattended-unmetered'))
  })

  it('refuses even your own turn while the profile is blocked, naming why', () => {
    const { mercury, refused } = port('mercury', 'credential-rejected')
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
  })
})
