import { afterEach, describe, expect, it, vi } from 'vitest'
import { snapshotWorkingTree } from './loop-diff'
import {
  createCheckpointHarness,
  createWorkspace,
  removeCheckpointDirectories
} from './loop-checkpoint.test-support'
import { closeHarnessDatabases } from './loop-driver.test-support'

const LOOP = 'loop-1'
const PERSON = { kind: 'desktop', paneKey: null, terminalHandle: null } as const
const FILES = ['app.txt', 'attempt.txt', 'score.txt']
const WORSE = ['worse\n', 'made by the failed attempt\n', '90\n']

type Options = Parameters<typeof createCheckpointHarness>[0]

afterEach(() => {
  vi.restoreAllMocks()
  closeHarnessDatabases()
  removeCheckpointDirectories()
})

const repository = () =>
  createWorkspace('git', { 'score.txt': '100\n', 'app.txt': 'start\n', 'user.txt': 'mine\n' })

/** Ends one good and one worse iteration, so the loop asks whether to go back to checkpoint 2. */
async function asking(options: Partial<Options> = {}, workspace = repository()) {
  const { write, read } = workspace
  const h = createCheckpointHarness({
    workspace,
    paid: true,
    asksOwner: true,
    work: [
      () => {
        write('score.txt', '70\n')
        write('app.txt', 'better\n')
      },
      () => {
        write('score.txt', '90\n')
        write('app.txt', 'worse\n')
        write('attempt.txt', 'made by the failed attempt\n')
      },
      () => write('score.txt', '60\n')
    ],
    ...options
  })
  await h.run()
  const view = () => h.service.get(LOOP)
  const pending = view()?.ownerDecisions?.pending
  if (!pending) {
    throw new Error('the loop asked nothing')
  }
  const files = () =>
    FILES.map((path) => {
      try {
        return read(path)
      } catch {
        return null
      }
    })
  return {
    ...h,
    pending,
    view,
    files,
    answer: (reply: 'approve' | 'decline') =>
      h.ownerDecisions.decide({ loopId: LOOP, decisionId: pending.id, answer: reply }, PERSON),
    restores: async () => (await h.checkpoints.list(LOOP)).restores,
    /** A person's own restore, from a preview they take now. */
    restoreAlone: async (paths: string[]) => {
      const { token } = await h.checkpoints.preview(LOOP, 2)
      return h.checkpoints.apply(LOOP, { checkpoint: 2, token, paths }, PERSON)
    }
  }
}

describe('asking the owner before going back to a checkpoint', () => {
  it('shows what would change, then restores it once and stays paused', async () => {
    const h = await asking()
    expect(h.pending).toMatchObject({
      kind: 'restore',
      title: 'Restore checkpoint 2 (70 ms)?',
      reason: expect.stringMatching(/^1 iteration ended worse than checkpoint 2/),
      evidenceIteration: { n: 2, attempt: 0 },
      preview: {
        files: [
          { path: 'attempt.txt', change: 'remove' },
          { path: 'app.txt', change: 'restore' },
          { path: 'score.txt', change: 'restore' }
        ],
        moreFiles: 0
      }
    })
    expect(h.pending.approvalBlocked).toBeUndefined()
    expect(h.files()).toEqual(WORSE)
    const spent = h.row()
    const ledger = h.view()?.budget

    await h.answer('approve')
    await h.answer('approve')

    expect(h.files()).toEqual(['better\n', null, '70\n'])
    expect(await h.restores()).toMatchObject([{ trigger: 'user', state: 'applied', files: FILES }])
    expect(h.view()).toMatchObject({
      state: 'paused',
      pauseReason: 'ask-before-next',
      ownerDecisions: { last: { state: 'applied' } }
    })
    expect(h.row()).toMatchObject({
      iterationsCompleted: spent.iterationsCompleted,
      activeMs: spent.activeMs,
      costUsd: spent.costUsd
    })
    expect(h.view()?.budget).toEqual(ledger)
  })

  it('files the next attempt as one that started from the restored checkpoint', async () => {
    const h = await asking()
    await h.answer('approve')
    await h.run()
    const [first, second, third] = h.attempts.report(h.row()).attempts
    expect(second?.input).toMatchObject({ restored: false, identity: first?.input.identity })
    // only the loop's own work was undone, so it still builds on the same state as the first one
    expect(third?.input).toMatchObject({
      restored: true,
      parentCheckpoint: 'checkpoint:2',
      identity: first?.input.identity
    })
    expect(third?.disposition).toBe('advanced')
  })

  it('names a new state when more than the checkpoint was in the restored files', async () => {
    const h = await asking()
    await h.restoreAlone(['score.txt'])
    await h.run()
    const [first, , third] = h.attempts.report(h.row()).attempts
    expect(third?.input).toMatchObject({ restored: true, parentCheckpoint: 'checkpoint:2' })
    expect(third?.input.identity).not.toBe(first?.input.identity)
  })

  it('goes on from the current files after a veto, and does not ask the same again', async () => {
    const h = await asking()
    await h.answer('decline')
    expect(await h.restores()).toEqual([])
    expect(h.files()).toEqual(WORSE)
    expect(h.view()).toMatchObject({ state: 'paused', pauseReason: 'checkpoint-recovery' })

    await h.run()
    expect(h.prompts).toHaveLength(3)
    expect(h.view()?.ownerDecisions?.pending).toBeUndefined()
  })

  it('refuses a preview that is out of date, with nothing changed', async () => {
    const h = await asking()
    h.workspace.write('app.txt', 'worse\nand my own line\n')
    await h.answer('approve')

    expect(h.files()).toEqual(['worse\nand my own line\n', ...WORSE.slice(1)])
    expect(await h.restores()).toMatchObject([{ state: 'conflict', files: [] }])
    expect(h.view()).toMatchObject({
      state: 'paused',
      pauseDetail: expect.stringContaining('the files changed after the preview'),
      ownerDecisions: { last: { state: 'failed' } }
    })
  })

  it('leaves files it does not own out of the proposal, and only restores its own', async () => {
    const workspace = repository()
    const h = await asking(
      {
        measure: () => {
          if (workspace.read('app.txt') === 'worse\n') {
            workspace.write('app.txt', 'worse\nand my own line\n')
          }
        }
      },
      workspace
    )
    expect(h.pending.preview.files).toEqual([
      { path: 'attempt.txt', change: 'remove' },
      { path: 'score.txt', change: 'restore' },
      { path: 'app.txt', change: 'keep' }
    ])
    await h.answer('approve')
    expect(h.files()).toEqual(['worse\nand my own line\n', null, '70\n'])
  })

  it('only pauses when none of the files that differ are its own', async () => {
    const workspace = createWorkspace('git', { 'score.txt': '100\n' })
    const h = createCheckpointHarness({
      workspace,
      asksOwner: true,
      work: [
        () => workspace.write('score.txt', '70\n'),
        () => workspace.write('score.txt', '90\n'),
        () => undefined
      ],
      measure: () => {
        if (workspace.read('score.txt') === '90\n') {
          workspace.write('score.txt', '91\n')
        }
      }
    })
    await h.run()
    expect(h.service.get(LOOP)).toMatchObject({
      pauseReason: 'checkpoint-recovery',
      pauseDetail: expect.stringContaining('resume to keep the current files')
    })
    expect(h.service.get(LOOP)?.ownerDecisions).toBeUndefined()
  })

  it.each([
    { outcome: 'failed', moment: 'while its files were being written' },
    { outcome: 'applied', moment: 'right after it was filed as done' }
  ] as const)('reports $outcome when the host stopped $moment', async ({ outcome }) => {
    const h = await asking()
    if (outcome === 'failed') {
      h.evidence.snapshotTree = async (target) => {
        if (h.workspace.read('score.txt') === '70\n') {
          throw new Error('killed')
        }
        return snapshotWorkingTree(target)
      }
    }
    vi.spyOn(h.store, 'updateLoop').mockImplementation(() => {
      throw new Error('killed')
    })
    // the process is gone before it can file how the decision ended
    h.database.connection().exec(
      `CREATE TRIGGER killed BEFORE UPDATE ON loop_owner_decisions
       WHEN OLD.state = 'approved' BEGIN SELECT RAISE(ABORT, 'killed'); END`
    )
    await expect(h.answer('approve')).rejects.toThrow('killed')
    h.database.connection().exec('DROP TRIGGER killed')

    const next = createCheckpointHarness({
      workspace: h.workspace,
      database: h.database,
      profile: h.profile,
      paid: true,
      asksOwner: true,
      work: [() => undefined]
    })
    await vi.waitFor(() => {
      expect(next.service.get(LOOP)).toMatchObject({
        state: 'paused',
        pauseReason: outcome === 'applied' ? 'ask-before-next' : 'checkpoint-recovery',
        ownerDecisions: { last: { id: h.pending.id, state: outcome } }
      })
    })
    expect(h.files()).toEqual(outcome === 'failed' ? WORSE : ['better\n', null, '70\n'])
    expect(await h.restores()).toHaveLength(1)
  })

  it('keeps the question open while someone else is at work on the files', async () => {
    const h = await asking()
    h.agents.rows = [
      { paneKey: 'x:y', worktreeId: 'wt-1', state: 'working', agentType: 'codex', receivedAt: 0 }
    ]
    await expect(h.answer('approve')).rejects.toThrow('codex (x:y)')
    expect(h.view()?.ownerDecisions?.pending?.id).toBe(h.pending.id)
    expect(await h.restores()).toEqual([])

    h.agents.rows = []
    await h.answer('approve')
    expect(h.files()).toEqual(['better\n', null, '70\n'])
  })

  it("lets a person's own restore replace the question, so only one of the two applies", async () => {
    const h = await asking()
    expect(await h.restoreAlone(['score.txt'])).toMatchObject({ state: 'applied' })
    expect(h.view()).toMatchObject({
      pauseReason: 'ask-before-next',
      ownerDecisions: { last: { state: 'superseded' } }
    })
    await expect(h.answer('approve')).rejects.toMatchObject({ code: 'loop_decision_stale' })
    expect(await h.restores()).toHaveLength(1)
  })

  it('makes a person wait while an approved restore runs, and the other way round', async () => {
    const writing = Promise.withResolvers<void>()
    const mayWrite = Promise.withResolvers<void>()
    const h = await asking()
    const { token } = await h.checkpoints.preview(LOOP, 2)
    const { snapshotTree } = h.evidence
    h.evidence.snapshotTree = async (target) => {
      writing.resolve()
      await mayWrite.promise
      return snapshotTree(target)
    }
    const own = { checkpoint: 2, token, paths: ['score.txt'] }

    const approved = h.answer('approve')
    await writing.promise
    await expect(h.checkpoints.apply(LOOP, own, PERSON)).rejects.toMatchObject({
      code: 'loop_decision_required'
    })
    await expect(h.checkpoints.keepCurrent(LOOP, PERSON)).rejects.toMatchObject({
      code: 'loop_decision_required'
    })
    mayWrite.resolve()
    await approved
    expect(await h.restores()).toHaveLength(1)

    const other = await asking()
    const again = await other.checkpoints.preview(LOOP, 2)
    const first = other.checkpoints.apply(LOOP, { ...own, token: again.token }, PERSON)
    await Promise.resolve()
    await expect(other.answer('approve')).rejects.toMatchObject({ code: 'loop_invalid_transition' })
    await first
    expect(other.view()?.ownerDecisions?.last?.state).toBe('superseded')
    expect(await other.restores()).toHaveLength(1)
  })

  it('takes keeping the current files as the answer', async () => {
    const h = await asking()
    await h.checkpoints.keepCurrent(LOOP, PERSON)
    expect(h.view()?.ownerDecisions).toMatchObject({ last: { state: 'declined' } })
    expect(h.view()?.ownerDecisions?.pending).toBeUndefined()
    await h.run()
    expect(h.prompts).toHaveLength(3)
  })
})
