import { describe, expect, it } from 'vitest'
import type { AvatarSessionState } from '../../shared/avatar/avatar-types'
import { emptyAvatarSessionState } from './avatar-runtime-ports'
import { planAvatarStart, type AvatarStartFacts } from './avatar-engine-plan'

function state(patch: Partial<AvatarSessionState>): AvatarSessionState {
  return { ...emptyAvatarSessionState(0), ...patch }
}

function facts(patch: Partial<AvatarStartFacts>): AvatarStartFacts {
  return {
    state: state({}),
    agent: 'claude',
    attached: false,
    claudeEligible: true,
    mercuryBlock: null,
    health: () => 'missing',
    ownerStart: false,
    mercuryUnattended: false,
    ...patch
  }
}

describe('planAvatarStart', () => {
  it('keeps Claude as it was: resumes a live chat and restarts a crashed one on its own', () => {
    const recorded = state({ sessionId: 'claude-1', engine: 'claude', status: 'running' })
    expect(planAvatarStart(facts({ state: recorded, health: () => 'alive' }))).toEqual({
      kind: 'attach',
      sessionId: 'claude-1'
    })
    expect(planAvatarStart(facts({ state: recorded, health: () => 'crashed' }))).toEqual({
      kind: 'restart',
      sessionId: 'claude-1'
    })
    // state from before engines were recorded ran on Claude
    const legacy = state({ sessionId: 'claude-0', engine: null })
    expect(planAvatarStart(facts({ state: legacy, health: () => 'alive' }))).toMatchObject({
      kind: 'attach'
    })
  })

  it('never starts or restarts a Mercury chat unless you did', () => {
    const mercury = facts({ agent: 'mercury-supervisor' })
    expect(planAvatarStart(mercury)).toEqual({ kind: 'down', refusal: 'unattended-unmetered' })
    const crashed = state({ sessionId: 'm-1', engine: 'mercury-supervisor', status: 'running' })
    expect(planAvatarStart({ ...mercury, state: crashed, health: () => 'crashed' })).toEqual({
      kind: 'down',
      refusal: 'unattended-unmetered'
    })
    expect(planAvatarStart({ ...mercury, ownerStart: true })).toEqual({ kind: 'fresh' })
  })

  it('restarts a crashed Mercury chat on its own only within metered limits you opted into', () => {
    const crashed = state({ sessionId: 'm-1', engine: 'mercury-supervisor', status: 'running' })
    const metered = facts({
      agent: 'mercury-supervisor',
      state: crashed,
      health: () => 'crashed',
      mercuryUnattended: true
    })
    expect(planAvatarStart(metered)).toEqual({ kind: 'restart', sessionId: 'm-1' })
    // a blocked profile stays down whatever its opt-in says
    expect(planAvatarStart({ ...metered, mercuryBlock: 'paused' })).toEqual({
      kind: 'down',
      refusal: 'paused'
    })
  })

  it('stays down while the Mercury profile is blocked, even when you start it', () => {
    expect(
      planAvatarStart(
        facts({ agent: 'mercury-supervisor', mercuryBlock: 'consent-required', ownerStart: true })
      )
    ).toEqual({ kind: 'down', refusal: 'consent-required' })
  })

  it('resumes the Claude conversation it left when you switch back', () => {
    const onMercury = state({
      sessionId: 'm-1',
      engine: 'mercury-supervisor',
      status: 'down',
      engineSessions: { claude: { sessionId: 'claude-1', providerSessionId: 'conv-1' } }
    })
    expect(planAvatarStart(facts({ state: onMercury, ownerStart: true }))).toEqual({
      kind: 'resume',
      sessionId: 'claude-1',
      providerSessionId: 'conv-1'
    })
  })
})
