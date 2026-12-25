import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { workspaceRestoreFence } from '../native-chat/checkpoints/workspace-restore-fence'
import {
  createCheckpointHarness,
  createWorkspace,
  removeCheckpointDirectories
} from './loop-checkpoint.test-support'
import { LoopCheckpointStore, WORKSPACE_STEPS_KEPT } from './loop-checkpoint-store'
import { closeHarnessDatabases } from './loop-driver.test-support'

afterEach(() => {
  closeHarnessDatabases()
  removeCheckpointDirectories()
})

describe('what a loop may restore by itself', () => {
  it.each([
    [
      'stopped ignoring',
      (workspace: ReturnType<typeof createWorkspace>) => workspace.write('.gitignore', '*.log\n')
    ],
    [
      'committed although git ignores it',
      (workspace: ReturnType<typeof createWorkspace>) => {
        workspace.git('add', '-f', 'private/.env')
        workspace.git('commit', '-q', '-m', 'the agent committed', 'private/.env')
      }
    ]
  ])('keeps a file from before the loop that the loop %s', async (_name, expose) => {
    const workspace = createWorkspace('git', { 'score.txt': '100\n', '.gitignore': 'private/\n' })
    workspace.write('private/.env', 'KEY=mine\n')
    const h = createCheckpointHarness({
      workspace,
      policy: { recovery: 'automatic' },
      work: [
        () => workspace.write('score.txt', '70\n'),
        () => {
          workspace.write('score.txt', '90\n')
          expose(workspace)
        },
        () => undefined
      ]
    })
    await h.run()
    expect(workspace.read('private/.env')).toBe('KEY=mine\n')
    expect(h.row()).toMatchObject({ pauseReason: 'checkpoint-recovery' })
    const best = (await h.checkpoints.list('loop-1')).checkpoints.find(({ roles }) =>
      roles.includes('best')
    )
    const { files } = await h.checkpoints.preview('loop-1', best?.reference.checkpoint ?? 0)
    expect(files.find(({ path }) => path === 'private/.env')).toMatchObject({
      change: 'remove',
      owner: 'unknown',
      state: 'needs-consent'
    })
  })

  it('writes nothing once the loop was paused while it waited its turn', async () => {
    const workspace = createWorkspace('git', { 'score.txt': '100\n' })
    const mayFinish = Promise.withResolvers<void>()
    const started = Promise.withResolvers<void>()
    let undo: Promise<void> | null = null
    const h = createCheckpointHarness({
      workspace,
      policy: { recovery: 'automatic' },
      work: [
        () => workspace.write('score.txt', '70\n'),
        () => {
          workspace.write('score.txt', '90\n')
          undo = workspaceRestoreFence.runRestore(workspace.root, async () => {
            started.resolve()
            await mayFinish.promise
          })
        },
        () => undefined
      ]
    })
    const restore = vi.spyOn(h.recording.restores, 'restore')
    const running = h.run()
    await started.promise
    await vi.waitFor(() => expect(restore).toHaveBeenCalled(), { timeout: 10_000 })
    await h.service.pause('loop-1', 'after-iteration')
    mayFinish.resolve()
    await undo
    await running
    expect(h.row()).toMatchObject({ state: 'paused', pauseReason: 'user' })
    expect(workspace.read('score.txt')).toBe('90\n')
  })

  it('does not trade a good result for a worse one after the best was withdrawn', async () => {
    const workspace = createWorkspace('git', { 'score.txt': '100\n' })
    let lucky = true
    const h = createCheckpointHarness({
      workspace,
      policy: { recovery: 'automatic' },
      work: [
        () => workspace.write('score.txt', '70\n'),
        () => workspace.write('score.txt', '40\n'),
        () => {
          lucky = false
          workspace.write('score.txt', '90\n')
        },
        () => workspace.write('score.txt', '55\n'),
        () => undefined
      ],
      measure: () => (workspace.read('score.txt') === '40\n' && !lucky ? '95' : undefined)
    })
    await h.run()
    expect(h.row().pauseDetail).toContain('its result was not reproduced')
    await h.run()
    expect(workspace.read('score.txt')).toBe('55\n')
    const { checkpoints } = await h.checkpoints.list('loop-1')
    expect(checkpoints.find(({ roles }) => roles.includes('best'))?.metrics).toMatchObject({
      value: 55
    })
  })

  it('counts an agent in a folder workspace that holds the same files', async () => {
    const workspace = createWorkspace('git', { 'score.txt': '100\n' })
    const h = createCheckpointHarness({
      workspace,
      policy: { recovery: 'automatic' },
      roots: { 'folder:parent': dirname(workspace.root), 'repo::nested': workspace.root },
      work: [
        () => workspace.write('score.txt', '70\n'),
        () => {
          workspace.write('score.txt', '90\n')
          h.agents.rows = ['folder:parent', 'repo::nested'].map((worktreeId) => ({
            paneKey: `in ${worktreeId}`,
            worktreeId,
            state: 'done' as const,
            receivedAt: h.state.clock
          }))
        },
        () => undefined
      ]
    })
    await h.run()
    expect(h.row().pauseDetail).toContain('also at work then: an agent (in folder:parent)')
    expect(h.row().pauseDetail).not.toContain('nested')
    expect(workspace.read('score.txt')).toBe('90\n')
  })

  it('counts a terminal agent that sends no reports, and restores nothing while it works', async () => {
    const workspace = createWorkspace('git', { 'score.txt': '100\n' })
    const h = createCheckpointHarness({
      workspace,
      policy: { recovery: 'automatic' },
      work: [
        () => workspace.write('score.txt', '70\n'),
        () => {
          workspace.write('score.txt', '90\n')
          h.agents.shown = true
        },
        () => {
          h.agents.shown = false
        }
      ]
    })
    await h.run()
    expect(h.row().pauseDetail).toContain('also at work then: a terminal agent')
    expect(workspace.read('score.txt')).toBe('90\n')

    const { checkpoints } = await h.checkpoints.list('loop-1')
    const best = checkpoints.find(({ roles }) => roles.includes('best'))!.reference.checkpoint
    const { token } = await h.checkpoints.preview('loop-1', best)
    const order = { checkpoint: best, token, paths: ['score.txt'], includeNotOwned: true }
    h.agents.shown = true
    expect(await h.checkpoints.apply('loop-1', order)).toMatchObject({
      state: 'conflict',
      reason: 'still at work in this workspace: a terminal agent'
    })
    h.agents.shown = false
    expect(await h.checkpoints.apply('loop-1', order)).toMatchObject({ state: 'applied' })
    expect(workspace.read('score.txt')).toBe('70\n')
  })

  it('does not put back outputs alone when the source beside them has no snapshot', async () => {
    const repository = createWorkspace('git', { 'pkg/score.txt': '100\n', 'pkg/out.txt': 'a\n' })
    const workspace = {
      ...repository,
      root: join(repository.root, 'pkg'),
      read: (path: string) => repository.read(`pkg/${path}`)
    }
    const h = createCheckpointHarness({
      workspace,
      policy: { recovery: 'automatic', outputs: ['out.txt'] },
      work: [
        () => {
          repository.write('pkg/score.txt', '70\n')
          repository.write('pkg/out.txt', 'b\n')
        },
        () => {
          repository.write('pkg/score.txt', '90\n')
          repository.write('pkg/out.txt', 'c\n')
        },
        () => undefined
      ]
    })
    await h.run()
    expect(h.row().pauseDetail).toContain('the workspace is a subfolder of its git repository')
    expect(workspace.read('out.txt')).toBe('c\n')
  })

  it('asks a person once the record of who changed what no longer reaches the checkpoint', async () => {
    const workspace = createWorkspace('git', { 'score.txt': '100\n' })
    const h = createCheckpointHarness({
      workspace,
      work: [() => workspace.write('score.txt', '110\n'), () => undefined]
    })
    await h.run()
    const baseline = (await h.checkpoints.list('loop-1')).checkpoints[0]?.reference.checkpoint ?? 0
    const ownerNow = async () =>
      (await h.checkpoints.preview('loop-1', baseline)).files.map(({ owner }) => owner)
    expect(await ownerNow()).toEqual(['loop'])

    const store = new LoopCheckpointStore(h.database)
    const last = store.listSteps('loop-1', 0).at(-1)?.after ?? { tree: null, outputs: null }
    for (let n = 0; n < WORKSPACE_STEPS_KEPT; n += 1) {
      const seq = store.openStep('loop-1', last)
      store.closeStep('loop-1', seq, { after: last, others: [], saved: [] })
    }
    store.release('loop-1', new Set([baseline]))
    expect(store.listSteps('loop-1', 0)).toHaveLength(WORKSPACE_STEPS_KEPT)
    expect(await ownerNow()).toEqual(['unknown'])
  })
})

describe('an evaluator beside named outputs that git ignores', () => {
  const adaptive = {
    version: 1 as const,
    evidenceScope: 'loop' as const,
    objective: {
      kind: 'complete' as const,
      signals: [
        {
          id: 'valid',
          required: true,
          runWhen: 'every-iteration' as const,
          probe: { kind: 'command' as const, command: 'valid', timeoutSeconds: 60 }
        },
        {
          id: 'docs',
          required: true,
          runWhen: 'every-iteration' as const,
          probe: { kind: 'evaluator' as const, condition: 'the docs are written' }
        }
      ]
    }
  }

  function documented(options: Partial<Parameters<typeof createCheckpointHarness>[0]>) {
    const workspace = createWorkspace('git', { 'valid.txt': 'no\n', '.gitignore': 'docs.txt\n' })
    workspace.write('docs.txt', 'empty\n')
    const h = createCheckpointHarness({
      workspace,
      adaptive,
      work: [
        () => workspace.write('docs.txt', 'written\n'),
        () => workspace.write('docs.txt', 'broken\n'),
        () => undefined
      ],
      ...options,
      policy: { outputs: ['docs.txt'], ...options.policy }
    })
    h.tools.evaluate.mockImplementation(async () =>
      workspace.read('docs.txt') === 'broken\n' || h.prompts.length === 2
        ? { verdict: 'not-met' as const, reason: 'the last turn broke the docs' }
        : { verdict: 'met' as const, reason: 'ok' }
    )
    return { ...h, workspace }
  }

  it('does not hold the last turn against the output that was restored after it', async () => {
    const h = documented({ policy: { recovery: 'automatic' } })
    await h.run()
    expect(h.workspace.read('docs.txt')).toBe('written\n')
    expect(h.prompts).toHaveLength(3)
    expect(h.tools.evaluate).toHaveBeenCalledTimes(3)
    const { checkpoints } = await h.checkpoints.list('loop-1')
    expect(checkpoints.filter(({ withdrawnReason }) => withdrawnReason !== null)).toEqual([])
  })

  it('does not take resuming after a restore for a review of the last turn', async () => {
    const h = documented({
      work: [
        () => h.workspace.write('docs.txt', 'written\n'),
        () => {
          h.workspace.write('docs.txt', 'broken\n')
          h.workspace.write('locked.txt', 'touched\n')
        }
      ],
      config: { protectedPaths: ['locked.txt'], caps: { maxIterations: 2 } }
    })
    await h.run()
    expect(h.row().pauseReason).toBe('protected-path')
    const evaluated = h.tools.evaluate.mock.calls.length
    const best = (await h.checkpoints.list('loop-1')).checkpoints.find(({ roles }) =>
      roles.includes('best')
    )
    const checkpoint = best?.reference.checkpoint ?? 0
    const { token } = await h.checkpoints.preview('loop-1', checkpoint)
    expect(
      await h.checkpoints.apply('loop-1', { checkpoint, token, paths: ['docs.txt'] })
    ).toMatchObject({ state: 'applied' })
    await h.run()
    expect(h.row().pauseReason).toBe('cap-iterations')
    expect(h.tools.evaluate).toHaveBeenCalledTimes(evaluated)
  })
})
