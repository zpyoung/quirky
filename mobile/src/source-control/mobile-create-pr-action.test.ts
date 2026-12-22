import { describe, expect, it, vi } from 'vitest'
import type {
  HostedReviewCreationBlockedReason,
  HostedReviewCreationEligibility
} from '../../../src/shared/hosted-review'
import {
  buildMobileCreatePrAction,
  type MobileCreatePrEligibilityState
} from './mobile-create-pr-action'
import { reviewEligibility } from './mobile-hosted-review.test-fixture'

function ready(
  overrides: Partial<HostedReviewCreationEligibility> = {}
): MobileCreatePrEligibilityState {
  return {
    kind: 'ready',
    eligibility: { ...reviewEligibility(overrides), reviewLookupOutcome: 'not_found' }
  }
}

function action(
  eligibilityState: MobileCreatePrEligibilityState = ready(),
  {
    branch = 'feature',
    busyAction = null
  }: { branch?: string | null; busyAction?: string | null } = {}
) {
  const onCreatePr = vi.fn()
  const descriptor = buildMobileCreatePrAction({ branch, eligibilityState, busyAction, onCreatePr })
  return { descriptor, onCreatePr }
}

describe('buildMobileCreatePrAction', () => {
  it('enables create when eligibility can create', () => {
    const { descriptor, onCreatePr } = action()

    expect(descriptor).toMatchObject({
      visible: true,
      label: 'Create Pull Request',
      disabled: false,
      pushFirst: false
    })
    descriptor.onPress()
    expect(onCreatePr).toHaveBeenCalledWith(false)
  })

  it('uses merge-request copy for GitLab', () => {
    expect(action(ready({ provider: 'gitlab' })).descriptor.label).toBe('Create Merge Request')
  })

  it('enables push-first creation when the branch needs push', () => {
    const { descriptor, onCreatePr } = action(
      ready({ canCreate: false, blockedReason: 'needs_push', nextAction: 'push' })
    )

    expect(descriptor).toMatchObject({ visible: true, disabled: false, pushFirst: true })
    descriptor.onPress()
    expect(onCreatePr).toHaveBeenCalledWith(true)
  })

  it.each<HostedReviewCreationBlockedReason>([
    'dirty',
    'no_upstream',
    'needs_sync',
    'default_branch',
    'auth_required'
  ])('shows a disabled hinted action for locally actionable %s', (blockedReason) => {
    const { descriptor } = action(ready({ canCreate: false, blockedReason }))

    expect(descriptor.visible).toBe(true)
    expect(descriptor.disabled).toBe(true)
    expect(descriptor.hint).toBeTruthy()
  })

  it('falls back to a disabled hinted action for other reachable blocked reasons', () => {
    const { descriptor } = action(
      ready({ canCreate: false, blockedReason: 'fork_head_unsupported' })
    )

    expect(descriptor).toMatchObject({ visible: true, disabled: true })
    expect(descriptor.hint).toContain('fork')
  })

  it.each<HostedReviewCreationBlockedReason>([
    'existing_review',
    'unsupported_provider',
    'detached_head',
    null
  ])('keeps a disabled status row for %s', (blockedReason) => {
    const { descriptor } = action(ready({ canCreate: false, blockedReason }))

    expect(descriptor).toMatchObject({ visible: true, disabled: true })
    expect(descriptor.hint).toBeTruthy()
  })

  it('keeps an unavailable row after errors but hides missing branches', () => {
    expect(action({ kind: 'error' }).descriptor).toMatchObject({
      visible: true,
      disabled: true,
      label: 'Review status unavailable'
    })
    expect(action(ready(), { branch: null }).descriptor.visible).toBe(false)
  })

  it('shows an in-flight spinner and disables the current action', () => {
    const { descriptor } = action(ready(), { busyAction: 'create-pr' })

    expect(descriptor).toMatchObject({ visible: true, disabled: true, loading: true })
  })

  it('disables without a spinner during unrelated git work', () => {
    const { descriptor, onCreatePr } = action(ready(), { busyAction: 'stage-all' })

    expect(descriptor).toMatchObject({ visible: true, disabled: true, loading: false })
    descriptor.onPress()
    expect(onCreatePr).not.toHaveBeenCalled()
  })

  it('keeps a disabled status row for providers without review creation', () => {
    expect(action(ready({ provider: 'unsupported' })).descriptor).toMatchObject({
      visible: true,
      disabled: true,
      label: 'Review creation unavailable for this provider'
    })
  })

  it('keeps a creatable button visible but disabled while a newer eligibility loads', () => {
    // A stale ready snapshot is retained during the next request: chrome stays, press does not fire.
    const eligibility = { ...reviewEligibility(), reviewLookupOutcome: 'not_found' } as const

    expect(action({ kind: 'loading', eligibility }).descriptor).toMatchObject({
      visible: true,
      disabled: true,
      loading: false
    })
  })
})

// The Create PR entry sits above the changed-files list, so appearing late shifts the list down.
describe('cold-mount layout stability (issue #8411)', () => {
  // A cold creatable branch has no prior snapshot, so `loading` carries no eligibility.
  const coldLoad: MobileCreatePrEligibilityState = { kind: 'loading', eligibility: null }

  it('reserves the button row while the first eligibility request is in flight', () => {
    expect([coldLoad, ready()].map((state) => action(state).descriptor.visible)).toEqual([
      true,
      true
    ])
  })

  it.each<[string, MobileCreatePrEligibilityState]>([
    ['existing review', ready({ canCreate: false, blockedReason: 'existing_review' })],
    ['unsupported provider', ready({ provider: 'unsupported' })],
    ['eligibility error', { kind: 'error' }]
  ])('keeps the cold-load footprint when %s resolves', (_label, resolved) => {
    expect([coldLoad, resolved].map((state) => action(state).descriptor.visible)).toEqual([
      true,
      true
    ])
  })

  it('does not offer a tappable action against unresolved eligibility', () => {
    expect(action(coldLoad).descriptor.disabled).toBe(true)
  })
})
