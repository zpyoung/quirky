import { describe, expect, it } from 'vitest'
import type { AvatarSessionState } from '../../shared/avatar/avatar-types'
import { emptyAvatarSessionState } from './avatar-runtime-ports'
import {
  planAvatarStart,
  planMercuryConnectionSwitch,
  switchAvatarEngineWhenIdle,
  switchAvatarMercuryConnectionWhenIdle,
  withoutEngineSession,
  type AvatarStartFacts
} from './avatar-engine-plan'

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

describe('switchAvatarMercuryConnectionWhenIdle', () => {
  it('refuses while busy without calling write, hold or commit', async () => {
    const calls: string[] = []
    const onMercury = state({ sessionId: 'm-1', engine: 'mercury-supervisor', status: 'running' })
    const switched = await switchAvatarMercuryConnectionWhenIdle(
      onMercury,
      false,
      async () => {
        calls.push('write')
      },
      {
        busy: async (id) => {
          calls.push(`busy:${id}`)
          return true
        },
        beforeWrite: async (id) => {
          calls.push(`beforeWrite:${id}`)
        },
        onWriteRejected: async () => {
          calls.push('rejected')
        },
        holdUnsent: async (id) => {
          calls.push(`hold:${id}`)
        },
        commit: async () => {
          calls.push('commit')
        }
      }
    )
    expect(switched).toBe(false)
    expect(calls).toEqual(['busy:m-1'])
  })

  it('calls write once when idle, holds unsent messages, and leaves prior session resumable on rejected write', async () => {
    const calls: string[] = []
    const onMercury = state({ sessionId: 'm-1', engine: 'mercury-supervisor', status: 'running' })
    await expect(
      switchAvatarMercuryConnectionWhenIdle(
        onMercury,
        true,
        async () => {
          calls.push('write')
          throw new Error('route write failed')
        },
        {
          busy: async () => false,
          beforeWrite: async (id) => {
            calls.push(`beforeWrite:${id}`)
          },
          onWriteRejected: async (id) => {
            calls.push(`onWriteRejected:${id}`)
          },
          holdUnsent: async (id) => {
            calls.push(`hold:${id}`)
          },
          commit: async () => {
            calls.push('commit')
          }
        }
      )
    ).rejects.toThrow('route write failed')
    expect(calls).toEqual(['beforeWrite:m-1', 'hold:m-1', 'write', 'onWriteRejected:m-1'])
  })

  it('retires an idle disabled session on engine switch and plans Mercury connection switches accurately', async () => {
    const disabled = state({
      sessionId: 'm-1',
      engine: 'mercury-supervisor',
      status: 'down',
      engineSessions: {
        claude: { sessionId: 'c-1', providerSessionId: 'p-1' },
        'mercury-supervisor': { sessionId: 'm-1', providerSessionId: 'gw-1' }
      }
    })
    expect(planMercuryConnectionSwitch(disabled)).toEqual({
      busySessionId: null,
      closeSessionId: 'm-1',
      mercurySessionId: 'm-1',
      currentIsMercury: true
    })
    expect(withoutEngineSession(disabled, 'mercury-supervisor')).toEqual({
      claude: { sessionId: 'c-1', providerSessionId: 'p-1' }
    })

    const retired: string[] = []
    const switched = await switchAvatarEngineWhenIdle(
      disabled,
      () => retired.push('write'),
      false,
      {
        busy: async () => true,
        retire: async (engine, id) => {
          retired.push(`retire:${engine}:${id}`)
        },
        down: () => retired.push('down')
      }
    )
    expect(switched).toBe(true)
    expect(retired).toEqual(['write', 'retire:mercury-supervisor:m-1', 'down'])
  })
})
