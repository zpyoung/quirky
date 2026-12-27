import { describe, expect, it, vi } from 'vitest'
import {
  createCheckpointDeltaTracker,
  ingestCheckpointDelta,
  judgeCheckpointScope,
  progressObservationAnnounce,
  type PiCheckpointSnapshot,
  type PiScopeEvidence
} from './rpc-session-progress'

type Outcome = PiCheckpointSnapshot['outcomes'][number]

const inScope: PiScopeEvidence = {
  verdict: 'in-scope',
  reason: 'within-allowed-paths',
  changedCount: 1,
  outsideCount: 0,
  required: true
}

const scopeUnset: PiScopeEvidence = {
  verdict: 'unknown',
  reason: 'scope-unset',
  changedCount: 1,
  outsideCount: 0,
  required: false
}

const failed: Outcome = { id: 'check:a', status: 'failed', evidence: 'failed:r1' }
const passed: Outcome = { id: 'check:a', status: 'passed', evidence: 'passed:100' }

function sourceOf(snaps: (PiCheckpointSnapshot | null)[]) {
  let index = 0
  return vi.fn(async () => {
    const snap = snaps[Math.min(index, snaps.length - 1)] ?? null
    index += 1
    return snap
  })
}

function trackerOf(snaps: (PiCheckpointSnapshot | null)[]) {
  return createCheckpointDeltaTracker({ checkpointSnapshot: sourceOf(snaps) }, 'session-1')
}

describe('createCheckpointDeltaTracker', () => {
  it('peeks without mutating until a validated commit advances the baseline', async () => {
    const tracker = trackerOf([
      { objective: 'obj-1', reference: 'rev-1', outcomes: [failed] },
      { objective: 'obj-1', reference: 'rev-2', outcomes: [passed], scope: inScope }
    ])
    const first = await tracker.delta()
    expect(first).toMatchObject({ delta: 'unknown', reference: 'rev-1' })
    first?.commit?.()
    const peeked = await tracker.delta()
    expect(peeked).toMatchObject({ delta: 'improved', reference: 'rev-2' })
    const again = await tracker.delta()
    expect(again).toMatchObject({ delta: 'improved', reference: 'rev-2' })
    expect(peeked?.commit?.()).toBe(false)
    expect(again?.commit?.()).toBe(true)
    expect(await tracker.delta()).toMatchObject({ delta: 'unknown', reference: 'rev-2' })
  })

  it('rejects a late commit after a reset instead of resurrecting the baseline', async () => {
    const tracker = trackerOf([
      { objective: 'obj-1', reference: 'rev-1', outcomes: [failed] },
      { objective: 'obj-1', reference: 'rev-2', outcomes: [passed], scope: inScope }
    ])
    const first = await tracker.delta()
    first?.commit?.()
    const late = await tracker.delta()
    expect(late).toMatchObject({ delta: 'improved' })
    tracker.reset()
    late?.commit?.()
    expect(await tracker.delta()).toMatchObject({ delta: 'unknown' })
  })

  it('expires the baseline when requirements change, then adopts the new set on commit', async () => {
    const other: Outcome = { id: 'check:b', status: 'failed', evidence: 'failed:r2' }
    const otherPassed: Outcome = { id: 'check:b', status: 'passed', evidence: 'passed:200' }
    const tracker = trackerOf([
      { objective: 'obj-1', reference: 'rev-1', outcomes: [failed] },
      { objective: 'obj-1', reference: 'rev-2', outcomes: [passed, other] },
      { objective: 'obj-1', reference: 'rev-3', outcomes: [passed, otherPassed], scope: inScope }
    ])
    const first = await tracker.delta()
    first?.commit?.()
    const changed = await tracker.delta()
    expect(changed).toMatchObject({ delta: 'unknown', reference: 'rev-2' })
    changed?.commit?.()
    expect(await tracker.delta()).toMatchObject({ delta: 'improved', reference: 'rev-3' })
  })

  it('expires the baseline on a missing snapshot or a disabled read', async () => {
    const tracker = trackerOf([
      { objective: 'obj-1', reference: 'rev-1', outcomes: [failed] },
      null,
      { objective: 'obj-1', reference: 'rev-2', outcomes: [passed], scope: inScope }
    ])
    const first = await tracker.delta()
    first?.commit?.()
    expect(await tracker.delta()).toBeNull()
    expect(await tracker.delta()).toMatchObject({ delta: 'unknown' })
    expect(await tracker.delta(false)).toBeNull()
    expect(await tracker.delta()).toMatchObject({ delta: 'unknown' })
  })
  it('rejects a late null after reset without erasing a newer baseline', async () => {
    const pending: ((snap: PiCheckpointSnapshot | null) => void)[] = []
    const source = vi.fn(
      (_sessionId: string) =>
        new Promise<PiCheckpointSnapshot | null>((resolve) => {
          pending.push(resolve)
        })
    )
    const tracker = createCheckpointDeltaTracker({ checkpointSnapshot: source }, 'session-1')
    const firstRead = tracker.delta()
    pending[0]?.({ objective: 'obj-1', reference: 'rev-1', outcomes: [failed] })
    const first = await firstRead
    expect(first?.commit?.()).toBe(true)
    const lateRead = tracker.delta()
    tracker.reset()
    const freshRead = tracker.delta()
    pending[2]?.({ objective: 'obj-1', reference: 'rev-2', outcomes: [passed], scope: inScope })
    const fresh = await freshRead
    expect(fresh).toMatchObject({ delta: 'unknown', reference: 'rev-2' })
    expect(fresh?.commit?.()).toBe(true)
    pending[1]?.(null)
    expect(await lateRead).toBeNull()
    const probe = tracker.delta()
    pending[3]?.({ objective: 'obj-1', reference: 'rev-3', outcomes: [failed] })
    expect(await probe).toMatchObject({ delta: 'worse' })
  })

  it('rejects out-of-order overlapping reads and their commits', async () => {
    const pending: ((snap: PiCheckpointSnapshot | null) => void)[] = []
    const source = vi.fn(
      (_sessionId: string) =>
        new Promise<PiCheckpointSnapshot | null>((resolve) => {
          pending.push(resolve)
        })
    )
    const tracker = createCheckpointDeltaTracker({ checkpointSnapshot: source }, 'session-1')
    const baseRead = tracker.delta()
    pending[0]?.({ objective: 'obj-1', reference: 'rev-0', outcomes: [failed] })
    const base = await baseRead
    expect(base?.commit?.()).toBe(true)
    const firstRead = tracker.delta()
    const secondRead = tracker.delta()
    pending[2]?.({ objective: 'obj-1', reference: 'rev-2', outcomes: [passed], scope: inScope })
    const second = await secondRead
    expect(second).toMatchObject({ delta: 'improved', reference: 'rev-2' })
    expect(second?.commit?.()).toBe(true)
    pending[1]?.({ objective: 'obj-1', reference: 'rev-3', outcomes: [failed] })
    expect(await firstRead).toBeNull()
    const probe = tracker.delta()
    pending[3]?.({ objective: 'obj-1', reference: 'rev-2', outcomes: [passed], scope: inScope })
    expect(await probe).toMatchObject({ delta: 'unknown', reference: 'rev-2' })
  })

  it('refuses cross-objective comparison and adopts only on validated commit', async () => {
    const failedAgain: Outcome = { id: 'check:a', status: 'failed', evidence: 'failed:r9' }
    const tracker = trackerOf([
      { objective: 'obj-1', reference: 'rev-1', outcomes: [failed] },
      { objective: 'obj-2', reference: 'rev-2', outcomes: [passed] },
      { objective: 'obj-2', reference: 'rev-3', outcomes: [failedAgain] },
      { objective: 'obj-2', reference: 'rev-4', outcomes: [passed] }
    ])
    const first = await tracker.delta()
    first?.commit?.()
    const switched = await tracker.delta()
    expect(switched).toMatchObject({ delta: 'unknown', reference: 'rev-2' })
    switched?.commit?.()
    expect(await tracker.delta()).toMatchObject({ delta: 'worse' })
  })

  it('does not call passing-to-unknown a regression', async () => {
    const unknownNow: Outcome = { id: 'check:a', status: 'unknown', evidence: 'unknown:pending' }
    const tracker = trackerOf([
      { objective: 'obj-1', reference: 'rev-1', outcomes: [passed] },
      { objective: 'obj-1', reference: 'rev-2', outcomes: [unknownNow] }
    ])
    const first = await tracker.delta()
    first?.commit?.()
    expect(await tracker.delta()).toMatchObject({ delta: 'unchanged' })
  })
})

describe('progressObservationAnnounce', () => {
  it('uses activity while a turn is open and a journaled status item after it closes', () => {
    const applied: unknown[] = []
    let openTurnId: string | null = 'turn-1'
    const lane = {
      get openTurnId() {
        return openTurnId
      },
      apply: (events: readonly unknown[]) => {
        applied.push(...events)
      }
    }
    const announce = progressObservationAnnounce(lane, () => 'observe')
    announce('Observation: during turn. No action taken.')
    openTurnId = null
    announce('Observation: progress recovered (spend-without-gain). No action taken.')
    expect(applied).toEqual([
      { type: 'activity', text: 'Observation: during turn. No action taken.' },
      expect.objectContaining({
        type: 'item.update',
        item: expect.stringMatching(/^progress-observation:[0-9a-f]{16}$/),
        scope: 'conversation',
        body: {
          kind: 'status',
          text: 'Observation: progress recovered (spend-without-gain). No action taken.'
        }
      })
    ])
    const offApplied: unknown[] = []
    const off = progressObservationAnnounce(
      {
        openTurnId: null,
        apply: (events: readonly unknown[]) => {
          offApplied.push(...events)
        }
      },
      () => 'off'
    )
    off('Observation: hidden. No action taken.')
    expect(offApplied).toEqual([])
  })
})

describe('judgeCheckpointScope', () => {
  const piFile = (path: string, change = 'replace') => ({
    path,
    change,
    owner: 'pi',
    state: 'ready'
  })

  it('claims no scope and requires none when the owner set no allowed paths', () => {
    expect(judgeCheckpointScope(undefined, [piFile('src/a.ts')])).toEqual({
      verdict: 'unknown',
      reason: 'scope-unset',
      changedCount: 1,
      outsideCount: 0,
      required: false
    })
    expect(judgeCheckpointScope([], [piFile('src/a.ts')])).toMatchObject({
      verdict: 'unknown',
      reason: 'scope-unset',
      required: false
    })
  })

  it('confirms edits inside explicit allowed paths, by file or directory prefix', () => {
    expect(judgeCheckpointScope(['src'], [piFile('src/a.ts'), piFile('src/deep/b.ts')])).toEqual({
      verdict: 'in-scope',
      reason: 'within-allowed-paths',
      changedCount: 2,
      outsideCount: 0,
      required: true
    })
    expect(judgeCheckpointScope(['src/a.ts'], [piFile('src/a.ts')])).toMatchObject({
      verdict: 'in-scope',
      required: true
    })
  })

  it('confirms out-of-scope only for attributed paths outside the allowed paths', () => {
    expect(judgeCheckpointScope(['src'], [piFile('src/a.ts'), piFile('docs/b.md')])).toEqual({
      verdict: 'out-of-scope',
      reason: 'outside-allowed-paths',
      changedCount: 2,
      outsideCount: 1,
      required: true
    })
  })

  it('keeps malformed host filenames unknown instead of claiming outside the workspace', () => {
    for (const path of ['/etc/passwd', '../escape.ts', 'a\\b.txt', ' leading.ts']) {
      expect(judgeCheckpointScope(['src'], [piFile(path)])).toMatchObject({
        verdict: 'unknown',
        reason: 'unattributable-path',
        required: true
      })
    }
  })

  it('keeps a create+remove pair crossing the allowed boundary unknown, never definite drift', () => {
    expect(
      judgeCheckpointScope(
        ['src'],
        [piFile('src/new.ts', 'remove'), piFile('docs/old.md', 'create')]
      )
    ).toMatchObject({ verdict: 'unknown', reason: 'possible-rename', required: true })
    expect(
      judgeCheckpointScope(
        ['src'],
        [piFile('docs/new.md', 'remove'), piFile('src/old.ts', 'create')]
      )
    ).toMatchObject({ verdict: 'unknown', reason: 'possible-rename', required: true })
  })

  it('keeps ambiguous attribution unknown: unknown owner, structural, possible rename', () => {
    expect(
      judgeCheckpointScope(
        ['src'],
        [{ path: 'src/a.ts', change: 'replace', owner: 'unknown', state: 'needs-consent' }]
      )
    ).toMatchObject({ verdict: 'unknown', reason: 'changed-by-unknown-owner', required: true })
    expect(
      judgeCheckpointScope(
        ['src'],
        [{ path: 'src/link', change: 'replace', owner: 'unknown', state: 'blocked' }]
      )
    ).toMatchObject({ verdict: 'unknown', reason: 'structural-change', required: true })
    expect(
      judgeCheckpointScope(
        ['src'],
        [piFile('src/new.ts', 'remove'), piFile('src/old.ts', 'create')]
      )
    ).toMatchObject({ verdict: 'unknown', reason: 'possible-rename', required: true })
  })

  it('keeps unsupported evidence unknown: no files, invalid allowed paths', () => {
    expect(judgeCheckpointScope(['src'], [])).toMatchObject({
      verdict: 'unknown',
      reason: 'no-changed-files',
      required: true
    })
    expect(judgeCheckpointScope(['../escape'], [piFile('src/a.ts')])).toMatchObject({
      verdict: 'unknown',
      reason: 'allowed-paths-invalid',
      required: true
    })
  })
})

describe('scope-gated checkpoint deltas', () => {
  const outOfScope: PiScopeEvidence = {
    verdict: 'out-of-scope',
    reason: 'outside-allowed-paths',
    changedCount: 2,
    outsideCount: 1,
    required: true
  }

  it('does not count an out-of-scope improvement as a gain, then recovers on a scoped one', async () => {
    const failedAgain: Outcome = { id: 'check:a', status: 'failed', evidence: 'failed:r9' }
    const passedAgain: Outcome = { id: 'check:a', status: 'passed', evidence: 'passed:300' }
    const tracker = trackerOf([
      { objective: 'obj-1', reference: 'rev-1', outcomes: [failed] },
      { objective: 'obj-1', reference: 'rev-2', outcomes: [passed], scope: outOfScope },
      { objective: 'obj-1', reference: 'rev-3', outcomes: [failedAgain], scope: inScope },
      { objective: 'obj-1', reference: 'rev-4', outcomes: [passedAgain], scope: inScope }
    ])
    const first = await tracker.delta()
    first?.commit?.()
    const drifted = await tracker.delta()
    expect(drifted).toMatchObject({ delta: 'unknown', outcome: 'improved', reference: 'rev-2' })
    expect(drifted?.scope).toEqual(outOfScope)
    // the validated drifted snapshot still becomes the baseline, so a later scoped
    // regression and a fresh scoped gain are both judged against it
    drifted?.commit?.()
    const regressed = await tracker.delta()
    expect(regressed).toMatchObject({ delta: 'worse', reference: 'rev-3' })
    regressed?.commit?.()
    expect(await tracker.delta()).toMatchObject({
      delta: 'improved',
      outcome: 'improved',
      reference: 'rev-4'
    })
  })

  it('still counts a verified improvement when no scope was set or evidenced (pre-scope behavior)', async () => {
    const tracker = trackerOf([
      { objective: 'obj-1', reference: 'rev-1', outcomes: [failed] },
      { objective: 'obj-1', reference: 'rev-2', outcomes: [passed] },
      { objective: 'obj-1', reference: 'rev-3', outcomes: [failed], scope: scopeUnset }
    ])
    const first = await tracker.delta()
    first?.commit?.()
    expect(await tracker.delta()).toMatchObject({ delta: 'improved', outcome: 'improved' })
  })

  it('reports a suppressed gain at ingestion without noting progress', () => {
    const noted: string[] = []
    let committed = false
    const observer = {
      objectiveScope: () => 'scope-1',
      noteCheckpointDelta: (delta: string, reference: string) => {
        noted.push(`${delta}:${reference}`)
        return true
      }
    }
    const scope = outOfScope
    const guard = {
      stopped: false,
      mode: 'observe' as const,
      scope: 'scope-1',
      verificationPending: false,
      checkpoint: {
        delta: 'unknown' as const,
        outcome: 'improved' as const,
        scope,
        reference: 'rev-2',
        commit: () => {
          committed = true
          return true
        }
      }
    }
    const outcome = ingestCheckpointDelta(observer, guard, 'scope-1', 'observe', 10)
    expect(outcome.suppressedGainScope).toEqual(outOfScope)
    expect(outcome.noted).toBe(false)
    expect(committed).toBe(true)
    expect(noted).toEqual([])
  })

  it('notes an in-scope improvement at ingestion', () => {
    const noted: string[] = []
    const observer = {
      objectiveScope: () => 'scope-1',
      noteCheckpointDelta: (delta: string, reference: string) => {
        noted.push(`${delta}:${reference}`)
        return true
      }
    }
    const guard = {
      stopped: false,
      mode: 'observe' as const,
      scope: 'scope-1',
      verificationPending: false,
      checkpoint: { delta: 'improved' as const, scope: inScope, reference: 'rev-2' }
    }
    const outcome = ingestCheckpointDelta(observer, guard, 'scope-1', 'observe', 10)
    expect(outcome).toMatchObject({ noted: true, suppressedGainScope: null })
    expect(noted).toEqual(['improved:rev-2'])
  })

  it('records confirmed out-of-scope work on unchanged and worse checks without claiming a gain', () => {
    const noted: string[] = []
    const observer = {
      objectiveScope: () => 'scope-1',
      noteCheckpointDelta: (delta: string, reference: string) => {
        noted.push(`${delta}:${reference}`)
        return true
      }
    }
    const guardFor = (delta: 'unchanged' | 'worse', reference: string) => ({
      stopped: false,
      mode: 'observe' as const,
      scope: 'scope-1',
      verificationPending: false,
      checkpoint: { delta, outcome: delta, scope: outOfScope, reference }
    })
    const unchanged = ingestCheckpointDelta(
      observer,
      guardFor('unchanged', 'rev-3'),
      'scope-1',
      'observe',
      10
    )
    expect(unchanged.outsideScope).toEqual(outOfScope)
    expect(unchanged.suppressedGainScope).toBeNull()
    expect(unchanged.noted).toBe(true)
    const worse = ingestCheckpointDelta(
      observer,
      guardFor('worse', 'rev-4'),
      'scope-1',
      'observe',
      20
    )
    expect(worse.outsideScope).toEqual(outOfScope)
    expect(noted).toEqual(['unchanged:rev-3', 'worse:rev-4'])
  })

  it('records nothing out-of-scope when no scope was required', () => {
    const observer = {
      objectiveScope: () => 'scope-1',
      noteCheckpointDelta: () => true
    }
    const guard = {
      stopped: false,
      mode: 'observe' as const,
      scope: 'scope-1',
      verificationPending: false,
      checkpoint: {
        delta: 'unchanged' as const,
        outcome: 'unchanged' as const,
        scope: scopeUnset,
        reference: 'rev-5'
      }
    }
    const outcome = ingestCheckpointDelta(observer, guard, 'scope-1', 'observe', 10)
    expect(outcome.outsideScope).toBeNull()
    expect(outcome.suppressedGainScope).toBeNull()
    expect(outcome.noted).toBe(true)
  })
})
