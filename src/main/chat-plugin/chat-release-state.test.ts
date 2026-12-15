import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ChatReleaseRef, ChatReleaseState } from '../../shared/chat-plugin/chat-release-status'
import {
  beginTrial,
  chatReleaseRollbackTarget,
  confirmTrial,
  createChatReleaseStateWriter,
  effectiveChatRelease,
  emptyChatReleaseState,
  failActive,
  failTrial,
  loadChatReleaseState,
  offerCandidate,
  recoverAtStartup,
  rejectCandidate,
  rollBackToBundled,
  saveChatReleaseState,
  trackChatReleaseFallback
} from './chat-release-state'

const AT = '2026-12-15T10:00:00.000Z'
const ref = (name: string): ChatReleaseRef => ({
  releaseId: name.repeat(64).slice(0, 64),
  version: `1.0.${name.charCodeAt(0)}`
})
const A = ref('a')
const B = ref('b')
const C = ref('c')

function state(overrides: Partial<ChatReleaseState> = {}): ChatReleaseState {
  return { ...emptyChatReleaseState(), ...overrides }
}

describe('trackChatReleaseFallback', () => {
  const failedActive = failActive(
    state({ active: B, previous: A }),
    B.releaseId,
    'render-error',
    AT
  )

  it('marks the previous release as the fallback when the effective release fails', () => {
    const before = state({ active: B, previous: A })
    expect(trackChatReleaseFallback(before, failedActive, null)).toEqual({ releaseId: A.releaseId })
  })

  it('clears the mark when the effective release changes for another reason', () => {
    const confirmed = state({ ...failedActive, active: C })
    expect(trackChatReleaseFallback(failedActive, confirmed, { releaseId: A.releaseId })).toBeNull()
  })

  it('does not mark a rejected candidate, which leaves the effective release unchanged', () => {
    const before = state({ active: A, candidate: B })
    const rejected = rejectCandidate(before, B.releaseId, 'load-error', AT)
    expect(trackChatReleaseFallback(before, rejected, null)).toBeNull()
  })

  it('seeds from loaded state whose last failure is no longer effective', () => {
    expect(trackChatReleaseFallback(null, failedActive, null)).toEqual({ releaseId: A.releaseId })
    expect(trackChatReleaseFallback(null, state({ active: A }), null)).toBeNull()
  })
})

describe('offerCandidate', () => {
  it('records a new candidate', () => {
    expect(offerCandidate(state(), A).candidate).toEqual(A)
  })

  it('leaves state unchanged for failed, active, previous or trial releases', () => {
    const cases = [
      state({ failed: [A.releaseId] }),
      state({ active: A }),
      state({ previous: A }),
      state({ trial: { release: A, fallback: null, startedAt: AT } })
    ]
    for (const s of cases) {
      expect(offerCandidate(s, A)).toBe(s)
    }
  })
})

describe('beginTrial', () => {
  it('opens a trial for the candidate with the active release as fallback', () => {
    const next = beginTrial(state({ active: A, candidate: B }), B, AT)
    expect(next.trial).toEqual({ release: B, fallback: A, startedAt: AT })
  })

  it('opens a trial for the rollback target previous', () => {
    const next = beginTrial(state({ active: B, previous: A }), A, AT)
    expect(next.trial).toEqual({ release: A, fallback: B, startedAt: AT })
  })

  it('refuses unknown refs, a second trial and failed releases', () => {
    const open = state({ candidate: B, trial: { release: C, fallback: null, startedAt: AT } })
    expect(beginTrial(open, B, AT)).toBe(open)
    const unknown = state({ candidate: B })
    expect(beginTrial(unknown, C, AT)).toBe(unknown)
    const failedPrevious = state({ previous: A, failed: [A.releaseId] })
    expect(beginTrial(failedPrevious, A, AT)).toBe(failedPrevious)
  })
})

describe('confirmTrial', () => {
  it('promotes the trial release and keeps the old active as previous', () => {
    const open = state({
      active: A,
      candidate: B,
      trial: { release: B, fallback: A, startedAt: AT }
    })
    const next = confirmTrial(open, B.releaseId)
    expect(next).toMatchObject({ active: B, previous: A, candidate: null, trial: null })
  })

  it('keeps an unrelated candidate', () => {
    const open = state({ candidate: C, trial: { release: B, fallback: null, startedAt: AT } })
    expect(confirmTrial(open, B.releaseId).candidate).toEqual(C)
  })

  it('leaves state unchanged for another id or no trial', () => {
    const open = state({ trial: { release: B, fallback: null, startedAt: AT } })
    expect(confirmTrial(open, A.releaseId)).toBe(open)
    const none = state()
    expect(confirmTrial(none, A.releaseId)).toBe(none)
  })
})

describe('failTrial', () => {
  const open = state({
    active: A,
    candidate: B,
    trial: { release: B, fallback: A, startedAt: AT }
  })

  it('marks the release failed and falls back to the previous active', () => {
    const next = failTrial(open, B.releaseId, 'render-error', AT)
    expect(next).toMatchObject({
      active: A,
      candidate: null,
      trial: null,
      failed: [B.releaseId],
      lastFailure: { release: B, reason: 'render-error', at: AT }
    })
  })

  it('clears previous when a rollback trial of it fails', () => {
    const rollback = state({
      active: B,
      previous: A,
      trial: { release: A, fallback: B, startedAt: AT }
    })
    const next = failTrial(rollback, A.releaseId, 'load-error', AT)
    expect(next).toMatchObject({ active: B, previous: null, trial: null })
  })

  it('caps the failed list at 20, newest last, without duplicates', () => {
    const many = Array.from({ length: 20 }, (_, i) => `id-${i}`)
    const next = failTrial({ ...open, failed: many }, B.releaseId, 'render-error', AT)
    expect(next.failed).toHaveLength(20)
    expect(next.failed.at(-1)).toBe(B.releaseId)
    expect(next.failed[0]).toBe('id-1')
    const repeated = failTrial(
      { ...open, failed: [B.releaseId, 'x'] },
      B.releaseId,
      'render-error',
      AT
    )
    expect(repeated.failed).toEqual(['x', B.releaseId])
  })

  it('leaves state unchanged for another id', () => {
    expect(failTrial(open, C.releaseId, 'render-error', AT)).toBe(open)
  })
})

describe('failActive', () => {
  it('falls back to an eligible previous release', () => {
    const next = failActive(state({ active: B, previous: A }), B.releaseId, 'unresponsive', AT)
    expect(next).toMatchObject({
      active: A,
      previous: null,
      failed: [B.releaseId],
      lastFailure: { release: B, reason: 'unresponsive', at: AT }
    })
  })

  it('falls back to bundled when previous is absent or already failed', () => {
    expect(failActive(state({ active: B }), B.releaseId, 'renderer-gone', AT).active).toBeNull()
    const failedPrevious = state({ active: B, previous: A, failed: [A.releaseId] })
    expect(failActive(failedPrevious, B.releaseId, 'renderer-gone', AT)).toMatchObject({
      active: null,
      previous: null
    })
  })

  it('moves an open trial fallback off the release that just failed', () => {
    const open = state({
      active: B,
      previous: A,
      trial: { release: C, fallback: B, startedAt: AT }
    })
    expect(failActive(open, B.releaseId, 'unresponsive', AT).trial?.fallback).toEqual(A)
  })

  it('leaves state unchanged when the id is not active', () => {
    const s = state({ active: B })
    expect(failActive(s, A.releaseId, 'unresponsive', AT)).toBe(s)
    const bundled = state()
    expect(failActive(bundled, A.releaseId, 'unresponsive', AT)).toBe(bundled)
  })
})

describe('rejectCandidate', () => {
  it('fails the candidate without opening a trial', () => {
    const next = rejectCandidate(
      state({ active: A, candidate: B }),
      B.releaseId,
      'incompatible-host',
      AT
    )
    expect(next).toMatchObject({
      active: A,
      candidate: null,
      trial: null,
      failed: [B.releaseId],
      lastFailure: { release: B, reason: 'incompatible-host', at: AT }
    })
  })

  it('leaves state unchanged unless the id is the candidate and not the trial or active release', () => {
    const noCandidate = state({ active: A })
    expect(rejectCandidate(noCandidate, B.releaseId, 'load-error', AT)).toBe(noCandidate)
    const other = state({ candidate: B })
    expect(rejectCandidate(other, C.releaseId, 'load-error', AT)).toBe(other)
    const trialing = state({
      active: A,
      candidate: B,
      trial: { release: B, fallback: A, startedAt: AT }
    })
    expect(rejectCandidate(trialing, B.releaseId, 'load-error', AT)).toBe(trialing)
  })
})

describe('rollBackToBundled', () => {
  it('keeps the active release as previous and drops any open trial', () => {
    const open = state({
      active: A,
      candidate: C,
      trial: { release: B, fallback: A, startedAt: AT }
    })
    expect(rollBackToBundled(open)).toMatchObject({
      active: null,
      previous: A,
      trial: null,
      candidate: C
    })
  })
})

describe('recoverAtStartup', () => {
  it('fails an open trial as interrupted', () => {
    const open = state({ active: A, trial: { release: B, fallback: A, startedAt: AT } })
    expect(recoverAtStartup(open, AT)).toMatchObject({
      active: A,
      trial: null,
      failed: [B.releaseId],
      lastFailure: { release: B, reason: 'interrupted', at: AT }
    })
  })

  it('leaves a state with no trial unchanged', () => {
    const s = state({ active: A })
    expect(recoverAtStartup(s, AT)).toBe(s)
  })
})

describe('effective release and rollback target', () => {
  it('renders the trial release, else active, else bundled', () => {
    expect(effectiveChatRelease(state())).toBeNull()
    expect(effectiveChatRelease(state({ active: A }))).toEqual(A)
    expect(
      effectiveChatRelease(state({ active: A, trial: { release: B, fallback: A, startedAt: AT } }))
    ).toEqual(B)
  })

  it('targets previous if eligible, else bundled when something is live, else nothing', () => {
    expect(chatReleaseRollbackTarget(state({ active: B, previous: A }))).toEqual(A)
    expect(
      chatReleaseRollbackTarget(state({ active: B, previous: A, failed: [A.releaseId] }))
    ).toBe('bundled')
    expect(chatReleaseRollbackTarget(state({ active: B }))).toBe('bundled')
    expect(
      chatReleaseRollbackTarget(state({ trial: { release: B, fallback: null, startedAt: AT } }))
    ).toBe('bundled')
    expect(chatReleaseRollbackTarget(state())).toBeNull()
  })
})

describe('state persistence', () => {
  let root: string

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'chat-release-state-'))
  })

  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  it('loads the empty state when no file exists', async () => {
    expect(await loadChatReleaseState(root)).toEqual(emptyChatReleaseState())
  })

  it('round-trips a saved state', async () => {
    const saved = state({
      active: B,
      previous: A,
      candidate: C,
      trial: { release: C, fallback: B, startedAt: AT },
      failed: ['x'],
      lastFailure: { release: A, reason: 'confirm-timeout', at: AT },
      avatarOverride: C
    })
    await saveChatReleaseState(createChatReleaseStateWriter(root), saved)
    expect(await loadChatReleaseState(root)).toEqual(saved)
  })

  it('renames unparseable and invalid files aside and loads the empty state', async () => {
    const bad = [
      '{not json',
      JSON.stringify({ schema: 2 }),
      JSON.stringify({ ...state(), failed: [1] })
    ]
    for (const [index, content] of bad.entries()) {
      await writeFile(join(root, 'state.json'), content)
      expect(await loadChatReleaseState(root, () => index)).toEqual(emptyChatReleaseState())
      expect(await readFile(join(root, `state.json.corrupt-${index}`), 'utf8')).toBe(content)
      expect((await readdir(root)).includes('state.json')).toBe(false)
    }
  })

  it('rejects a state whose last failure has an unknown reason', async () => {
    const invalid = state({ lastFailure: { release: A, reason: 'render-error', at: AT } })
    await writeFile(
      join(root, 'state.json'),
      JSON.stringify({ ...invalid, lastFailure: { ...invalid.lastFailure, reason: 'bogus' } })
    )
    expect(await loadChatReleaseState(root, () => 1)).toEqual(emptyChatReleaseState())
  })

  it('trims an oversized failed list to the newest 20 on load', async () => {
    const failed = Array.from({ length: 25 }, (_, i) => `id-${i}`)
    await writeFile(join(root, 'state.json'), JSON.stringify(state({ failed })))
    expect((await loadChatReleaseState(root)).failed).toEqual(failed.slice(-20))
  })
})
