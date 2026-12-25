import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  completeObjective,
  makeAdaptiveLoop,
  pendingRestore
} from '../../shared/fork-loops/adaptive-loop.test-fixture'
import type { LoopSnapshot } from '../../shared/fork-loops/loop-types'
import type { LoopCaller } from './loop-caller'
import { LoopDatabase } from './loop-database'
import { LoopHandoffRecords } from './loop-handoff-records'
import {
  createLoopOwnerDecisions,
  proposeLoopDecision,
  type LoopDecisionExecutor,
  type LoopDecisionProposal
} from './loop-owner-decisions'
import { LoopService } from './loop-service'
import { LoopStore } from './loop-store'

const LOOP = 'loop-1'
const DECISION = 'decision-1'
const CALLER: LoopCaller = { kind: 'desktop', paneKey: null, terminalHandle: null }
const PROPOSAL: LoopDecisionProposal = {
  kind: 'restore',
  objectiveRevision: 1,
  title: pendingRestore.title,
  reason: pendingRestore.reason,
  evidenceIteration: null,
  preview: { files: pendingRestore.preview.files, keeps: [], cannotUndo: [] },
  restore: {
    reference: {
      version: 1,
      loopId: LOOP,
      checkpoint: 1,
      objectiveRevision: 1,
      scope: 'loop',
      attempt: null,
      input: null,
      outputs: null,
      epoch: 0
    },
    token: 'token-1',
    paths: ['src/parser.ts']
  }
}
const answer = (reply: 'approve' | 'decline') => ({
  loopId: LOOP,
  decisionId: DECISION,
  answer: reply
})

let database: LoopDatabase
let store: LoopStore
let clock: number

/** A second call over the same database is what a restarted host sees. */
function openHost({
  restore,
  reset
}: Partial<Record<'restore' | 'reset', LoopDecisionExecutor['execute']>> = {}) {
  const ownerDecisions = createLoopOwnerDecisions({
    database,
    executors: {
      ...(restore ? { restore: { execute: restore } } : {}),
      ...(reset ? { reset: { execute: reset } } : {})
    },
    now: () => clock
  })
  const service = new LoopService({
    store,
    ownerDecisions,
    runtime: {},
    driverDeps: {
      observer: { observeIteration: vi.fn(async () => ({ kind: 'unverifiable' as const })) },
      inputAttribution: { noteLoopWrite: vi.fn(), userIdleFor: () => true },
      handoffs: { records: new LoopHandoffRecords(database) },
      tools: {
        snapshotTree: async () => null,
        diffTrees: async () => ({ added: 0, removed: 0, files: [] }),
        runCheck: async () => {
          throw new Error('a decision ran a check')
        },
        evaluate: async () => ({ verdict: 'not-met', reason: '' }),
        readUsage: async () => null,
        readUsageLimit: () => null
      },
      targets: async () => {
        throw new Error('a decision reached the workspace')
      }
    },
    notify: vi.fn(),
    isEvaluatorAvailable: () => true,
    now: () => clock
  })
  return { ownerDecisions, service }
}

function propose(proposal: Partial<LoopDecisionProposal> = {}, id = DECISION): void {
  proposeLoopDecision({ database, store, now: () => clock, newId: () => id }, LOOP, {
    ...PROPOSAL,
    ...proposal
  })
}

const snapshotOf = ({ service }: ReturnType<typeof openHost>): LoopSnapshot | null =>
  service.get(LOOP)

beforeEach(() => {
  clock = 1_000
  database = new LoopDatabase(':memory:')
  store = new LoopStore(database, () => clock)
  store.insertLoop({
    id: LOOP,
    worktreeId: 'folder:f1',
    workspaceKind: 'folder',
    executionHostId: 'local',
    name: 'Fix the parser',
    slug: LOOP,
    agent: 'claude',
    preset: 'until-done',
    config: makeAdaptiveLoop(completeObjective, null).config,
    state: 'running'
  })
})

afterEach(() => {
  database.close()
  vi.restoreAllMocks()
})

describe('loop owner decisions', () => {
  it('pauses the loop and keeps it paused after a decline, without running anything', async () => {
    const restore = vi.fn(async () => 'applied' as const)
    propose()
    const host = openHost({ restore })
    expect(snapshotOf(host)).toMatchObject({
      state: 'paused',
      ownerDecisions: { pending: { id: DECISION } }
    })

    await host.ownerDecisions.decide(answer('decline'), CALLER)

    expect(restore).not.toHaveBeenCalled()
    const after = snapshotOf(host)
    expect(after?.state).toBe('paused')
    expect(after?.ownerDecisions).toMatchObject({ last: { id: DECISION, state: 'declined' } })
    expect(after?.ownerDecisions?.pending).toBeUndefined()
  })

  it('takes a repeated answer once and refuses the opposite one', async () => {
    const restore = vi.fn(async () => 'applied' as const)
    propose()
    const { ownerDecisions } = openHost({ restore })

    await ownerDecisions.decide(answer('approve'), CALLER)
    await ownerDecisions.decide(answer('approve'), CALLER)

    expect(restore).toHaveBeenCalledTimes(1)
    await expect(ownerDecisions.decide(answer('decline'), CALLER)).rejects.toMatchObject({
      code: 'loop_decision_stale'
    })
  })

  it('refuses approval on a host that can not make the change, and stays pending', async () => {
    propose()
    const host = openHost()

    await expect(host.ownerDecisions.decide(answer('approve'), CALLER)).rejects.toMatchObject({
      code: 'loop_config_unsupported'
    })
    expect(snapshotOf(host)?.ownerDecisions?.pending?.approvalBlocked).toBe('recovery-unsupported')
  })

  it('refuses to resume while a proposal is open', async () => {
    propose()
    const host = openHost()

    await expect(host.service.resume(LOOP)).rejects.toMatchObject({
      code: 'loop_decision_required'
    })
    expect(snapshotOf(host)?.state).toBe('paused')
  })

  it('withdraws the proposal when a setting changes, but not when only the name or nothing does', async () => {
    propose()
    const host = openHost()

    await host.service.edit(LOOP, { name: 'Renamed' })
    await host.service.edit(LOOP, { flowQueries: false })
    expect(snapshotOf(host)?.ownerDecisions?.pending?.id).toBe(DECISION)

    await host.service.edit(LOOP, { caps: { maxIterations: 20 } })
    expect(snapshotOf(host)?.ownerDecisions).toMatchObject({ last: { state: 'superseded' } })
    await expect(host.ownerDecisions.decide(answer('approve'), CALLER)).rejects.toMatchObject({
      code: 'loop_decision_stale'
    })
  })

  it('withdraws the proposal when the loop is stopped', async () => {
    propose()
    const stopped = await openHost().service.stop(LOOP, 'now')
    expect(stopped.state).toBe('stopped')
    expect(stopped.ownerDecisions).toMatchObject({ last: { state: 'superseded' } })
  })

  it('keeps one pending proposal across a restart', () => {
    propose()
    openHost().service.start()
    const restarted = openHost()

    expect(snapshotOf(restarted)?.ownerDecisions?.pending?.id).toBe(DECISION)
    expect(() => propose()).toThrow(expect.objectContaining({ code: 'loop_invalid_transition' }))
  })

  it('reports a change the host stopped in as unknown, not as done', async () => {
    propose({ kind: 'reset', restore: undefined })
    const never = vi.fn(() => new Promise<'applied'>(() => {}))
    void openHost({ reset: never }).ownerDecisions.decide(answer('approve'), CALLER)
    expect(never).toHaveBeenCalledTimes(1)

    const restarted = openHost({ reset: never })
    expect(snapshotOf(restarted)?.ownerDecisions).toMatchObject({ last: { state: 'unknown' } })
    expect(never).toHaveBeenCalledTimes(1)
  })

  it('reports an approved change that throws at once as unknown, not as still running', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    propose({ kind: 'reset', restore: undefined })
    const host = openHost({
      reset: () => {
        throw new Error('no snapshot')
      }
    })
    await host.ownerDecisions.decide(answer('approve'), CALLER)
    expect(snapshotOf(host)?.ownerDecisions).toMatchObject({ last: { state: 'unknown' } })
  })

  it('makes an approved reset once, however often the answer is sent', async () => {
    propose({ kind: 'reset', restore: undefined })
    const reset = vi.fn(async () => 'applied' as const)
    const host = openHost({ reset })
    await host.ownerDecisions.decide(answer('approve'), CALLER)
    await host.ownerDecisions.decide(answer('approve'), CALLER)
    expect(reset).toHaveBeenCalledTimes(1)
    expect(snapshotOf(host)).toMatchObject({
      state: 'paused',
      ownerDecisions: { last: { kind: 'reset', state: 'applied' } }
    })
  })

  it('reports a restore that threw before it filed anything as failed', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    propose()
    const host = openHost({ restore: () => Promise.reject(new Error('busy')) })
    await host.ownerDecisions.decide(answer('approve'), CALLER)
    expect(snapshotOf(host)?.ownerDecisions).toMatchObject({ last: { state: 'failed' } })
  })

  it('offers no approval for a restore that does not say what to restore', async () => {
    propose({ restore: undefined })
    const restore = vi.fn(async () => 'applied' as const)
    const host = openHost({ restore })
    expect(snapshotOf(host)?.ownerDecisions?.pending?.approvalBlocked).toBe('snapshot-missing')
    await expect(host.ownerDecisions.decide(answer('approve'), CALLER)).rejects.toMatchObject({
      code: 'loop_config_unsupported'
    })
    expect(restore).not.toHaveBeenCalled()
  })

  it.each(['snapshot-missing', 'folder-no-recovery'] as const)(
    'refuses an approval the host could make when this change is blocked: %s',
    async (approvalBlocked) => {
      propose({ approvalBlocked })
      const restore = vi.fn(async () => 'applied' as const)
      const host = openHost({ restore })
      await expect(host.ownerDecisions.decide(answer('approve'), CALLER)).rejects.toMatchObject({
        code: 'loop_config_unsupported'
      })
      await host.ownerDecisions.decide(answer('decline'), CALLER)
      expect(restore).not.toHaveBeenCalled()
      expect(snapshotOf(host)?.ownerDecisions).toMatchObject({ last: { state: 'declined' } })
    }
  )

  it('never applies an answer to a replaced proposal to the one that replaced it', async () => {
    propose()
    const restore = vi.fn(async () => 'applied' as const)
    const host = openHost({ restore })
    host.ownerDecisions.supersede(LOOP)
    store.updateLoop(LOOP, { state: 'running', pauseReason: null })
    propose({}, 'decision-2')
    await expect(host.ownerDecisions.decide(answer('approve'), CALLER)).rejects.toMatchObject({
      code: 'loop_decision_stale'
    })
    expect(restore).not.toHaveBeenCalled()
    expect(snapshotOf(host)?.ownerDecisions?.pending?.id).toBe('decision-2')
  })

  it('stops at once while an approved change runs, and still records how that ended', async () => {
    propose()
    const change = Promise.withResolvers<'applied'>()
    const host = openHost({ restore: () => change.promise })
    snapshotOf(host)
    const answered = host.ownerDecisions.decide(answer('approve'), CALLER)
    await host.service.stop(LOOP, 'now')
    expect(snapshotOf(host)).toMatchObject({
      state: 'stopped',
      ownerDecisions: { last: { state: 'approved' } }
    })
    change.resolve('applied')
    await answered
    expect(snapshotOf(host)).toMatchObject({
      state: 'stopped',
      ownerDecisions: { last: { state: 'applied' } }
    })
  })

  it('stores a file name without the characters that would disguise it', () => {
    propose({
      preview: {
        files: [{ path: 'src/\u202etxt.exe', change: 'remove' }],
        keeps: [],
        cannotUndo: []
      }
    })
    const files = snapshotOf(openHost())?.ownerDecisions?.pending?.preview.files
    expect(files).toEqual([{ path: 'src/txt.exe', change: 'remove' }])
  })

  it('stores a proposal without the secrets in its text and counts files past the limit', () => {
    propose({
      reason: 'The check printed API_KEY=sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789',
      preview: {
        files: Array.from({ length: 60 }, (_, index) => ({
          path: `src/file-${index}.ts`,
          change: index === 59 ? ('remove' as const) : ('restore' as const)
        })),
        keeps: [],
        cannotUndo: []
      }
    })
    const pending = snapshotOf(openHost())?.ownerDecisions?.pending
    expect(pending?.reason).toContain('The check printed')
    expect(pending?.reason).not.toContain('abcdefghijklmnopqrstuvwxyz')
    expect(pending?.preview.files).toHaveLength(50)
    expect(pending?.preview.files[0]).toEqual({ path: 'src/file-59.ts', change: 'remove' })
    expect(pending?.preview.moreFiles).toBe(10)
  })
})
