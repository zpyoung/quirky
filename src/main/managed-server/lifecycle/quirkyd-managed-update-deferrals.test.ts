import { afterEach, describe, expect, it } from 'vitest'
import {
  clearManagedQuirkydUpdateDeferral,
  currentManagedQuirkydUpdateDeferral,
  recordManagedQuirkydUpdateDeferral,
  type QuirkydIncumbent
} from './quirkyd-managed-update-deferrals'

const ACTIVE = '0.1.0+fb47a73e01d4'
const CANDIDATE = '0.1.0+9150d77ce015'
const ACTIVATED_AT = '2026-11-01T10:00:00.000Z'

const NONE: QuirkydIncumbent = { active: null, activatedAt: null }
const RUNNING: QuirkydIncumbent = { active: ACTIVE, activatedAt: ACTIVATED_AT }

function defer(incumbent: QuirkydIncumbent, candidateVersion = CANDIDATE): void {
  recordManagedQuirkydUpdateDeferral(
    'env-1',
    {
      outcome: 'deferred',
      candidateVersion,
      code: 'quirkyd_activation_fence_busy',
      reason: 'Another update holds this host.',
      forceable: false
    },
    incumbent
  )
}

afterEach(() => clearManagedQuirkydUpdateDeferral('env-1'))

describe('a recorded update deferral', () => {
  it.each([
    ['no build', NONE],
    ['the same build', RUNNING]
  ])('stays while the host still runs %s', (_label, incumbent) => {
    defer(incumbent)
    expect(currentManagedQuirkydUpdateDeferral('env-1', { ...incumbent })).toEqual({
      outcome: 'deferred',
      candidateVersion: CANDIDATE,
      code: 'quirkyd_activation_fence_busy',
      reason: 'Another update holds this host.',
      forceable: false,
      deferredAt: expect.any(String)
    })
  })

  it.each([
    [
      'another build of the same release',
      RUNNING,
      { active: '0.1.0+aaaaaaaaaaaa', activatedAt: '2026-11-02T10:00:00.000Z' }
    ],
    ['a first build', NONE, RUNNING],
    [
      'the same build activated again',
      RUNNING,
      { ...RUNNING, activatedAt: '2026-11-03T10:00:00.000Z' }
    ]
  ])('is dropped once the host moves to %s', (_label, atDeferral, movedTo) => {
    defer(atDeferral)
    expect(currentManagedQuirkydUpdateDeferral('env-1', movedTo)).toBeNull()
    expect(currentManagedQuirkydUpdateDeferral('env-1', atDeferral)).toBeNull()
  })

  it('is dropped when its candidate is the build the host already runs', () => {
    defer(RUNNING, ACTIVE)
    expect(currentManagedQuirkydUpdateDeferral('env-1', RUNNING)).toBeNull()
  })
})
