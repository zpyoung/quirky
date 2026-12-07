import { describe, expect, it } from 'vitest'
import { avatarCheckFacts } from './avatar-check-facts'

const worktree = (fields: Record<string, unknown>) => ({
  worktree: { displayName: 'billing main', branch: 'main', isArchived: false, ...fields }
})

describe('avatarCheckFacts', () => {
  it('worktree.show: label falls back to branch and state follows the precedence order', () => {
    expect(avatarCheckFacts('worktree.show', worktree({ displayName: '' }))?.label).toBe('main')
    const state = (fields: Record<string, unknown>) =>
      avatarCheckFacts('worktree.show', worktree(fields))?.state
    expect(state({ removing: true, removalError: 'busy', isArchived: true, locked: true })).toBe(
      'removing'
    )
    expect(state({ removalError: 'busy', isArchived: true, prunable: true })).toBe('removal-failed')
    expect(state({ isArchived: true, prunable: true, locked: true })).toBe('archived')
    expect(state({ prunable: true, locked: true })).toBe('prunable')
    expect(state({ locked: true })).toBe('locked')
    expect(state({ workspaceStatus: 'merged!' })).toBe('active')
    expect(
      avatarCheckFacts('worktree.show', worktree({ workspaceStatus: 'merged!' }))?.detail
    ).toBe('merged!')
  })

  it('workstream.get: closed when archived, else the orchestrator state, with live workers', () => {
    const result = (archivedAt: string | null) => ({
      workstream: { name: 'Billing revamp', archivedAt, orchestrator: { state: 'running' } },
      liveWorkerCount: 3
    })
    expect(avatarCheckFacts('workstream.get', result(null))).toEqual({
      label: 'Billing revamp',
      state: 'running',
      detail: '3 workers'
    })
    expect(avatarCheckFacts('workstream.get', result('2026-12-01T00:00:00Z'))?.state).toBe('closed')
  })

  it('loops:get: name, state, and pause reason with iterations', () => {
    expect(
      avatarCheckFacts('loops:get', {
        name: 'flaky',
        state: 'paused',
        pauseReason: 'cap-iterations',
        iterationsCompleted: 12
      })
    ).toEqual({ label: 'flaky', state: 'paused', detail: 'cap-iterations · 12 iterations' })
  })

  it('heimdall:detail: an unverifiable watcher is never reported in its last healthy state', () => {
    const detail = (contact: string) => ({
      watcher: { entry: { name: 'PR sitter', status: { state: 'watching' } }, contact }
    })
    expect(avatarCheckFacts('heimdall:detail', detail('live'))).toEqual({
      label: 'PR sitter',
      state: 'watching',
      detail: 'live'
    })
    expect(avatarCheckFacts('heimdall:detail', detail('unverifiable'))?.state).toBe('unverifiable')
  })

  it('hostedReview.show: PR number, lifecycle, draft when an open draft, and no review with its reason', () => {
    const show = (lifecycle: string, draft: boolean) => ({
      review: { reviewNumber: 418, lifecycle, draft }
    })
    expect(avatarCheckFacts('hostedReview.show', show('open', false))).toEqual({
      label: 'PR #418',
      state: 'open'
    })
    expect(avatarCheckFacts('hostedReview.show', show('open', true))?.state).toBe('draft')
    expect(avatarCheckFacts('hostedReview.show', show('merged', true))?.state).toBe('merged')
    expect(avatarCheckFacts('hostedReview.show', { review: null, reason: 'folder' })).toEqual({
      label: 'No review',
      state: 'none',
      detail: 'folder'
    })
  })

  it('hostedReview.checks: rolls up required checks only', () => {
    const checks = (list: { required: boolean; state: string }[], checksComplete = true) => ({
      headSha: 'abcdef1234567',
      checks: list,
      checksComplete
    })
    const state = (list: { required: boolean; state: string }[], complete?: boolean) =>
      avatarCheckFacts('hostedReview.checks', checks(list, complete))?.state
    expect(
      avatarCheckFacts('hostedReview.checks', checks([{ required: true, state: 'passed' }]))
    ).toEqual({
      label: 'Checks on abcdef1',
      state: 'green',
      detail: '1 passed'
    })
    expect(
      state([
        { required: false, state: 'failed' },
        { required: true, state: 'passed' }
      ])
    ).toBe('green')
    expect(
      state([
        { required: true, state: 'failed' },
        { required: true, state: 'pending' }
      ])
    ).toBe('red')
    expect(state([{ required: true, state: 'pending' }])).toBe('pending')
    expect(state([{ required: true, state: 'passed' }], false)).toBe('unknown')
  })

  it('hostedReview.failures: counts failed jobs and names the first, never by log state', () => {
    expect(
      avatarCheckFacts('hostedReview.failures', {
        headSha: 'abc',
        jobs: [
          { name: 'unit', logState: 'unavailable' },
          { name: 'lint', logState: 'available' }
        ]
      })
    ).toEqual({ label: 'CI failures', state: '2 failed jobs', detail: 'unit' })
    expect(avatarCheckFacts('hostedReview.failures', { headSha: 'abc', jobs: [] })?.state).toBe(
      'none'
    )
  })

  it('stores nothing when the result lacks a field the mapping needs', () => {
    expect(avatarCheckFacts('loops:get', { name: 'flaky' })).toBeNull()
    expect(avatarCheckFacts('status.get', { ok: true })).toBeNull()
  })
})
