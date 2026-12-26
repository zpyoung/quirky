import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { workspaceRestoreFence } from '../native-chat/checkpoints/workspace-restore-fence'
import { staleReferenceReason } from '../../shared/fork-loops/loop-checkpoint'
import { sha256Of } from './loop-artifact-store'
import { ENDED_LOOP_FILES_KEPT_MS } from './loop-checkpoints'
import { snapshotWorkingTree } from './loop-diff'
import { closeHarnessDatabases } from './loop-driver.test-support'
import { TWO_AGENTS } from './loop-agent-plan.test-support'
import {
  createCheckpointHarness,
  createWorkspace,
  improve,
  removeCheckpointDirectories
} from './loop-checkpoint.test-support'

afterEach(() => {
  closeHarnessDatabases()
  removeCheckpointDirectories()
})

/** A repository a person is in the middle of using: one file half staged, one untracked. */
function dirtyRepository() {
  const workspace = createWorkspace('git', {
    'score.txt': '100\n',
    'app.txt': 'start\n',
    'user.txt': 'one\ntwo\n',
    'colleague.txt': 'theirs\n',
    'valid.txt': 'yes\n'
  })
  workspace.write('user.txt', 'one staged\ntwo\n')
  workspace.git('add', 'user.txt')
  workspace.write('user.txt', 'one staged\ntwo unstaged\n')
  workspace.write('scratch.txt', 'untracked\n')
  return workspace
}

/** Pauses after one good iteration and one bad one that touched the same files and added one. */
async function regressed(
  options: Partial<Parameters<typeof createCheckpointHarness>[0]> = {},
  workspace = dirtyRepository()
) {
  const { write } = workspace
  const h = createCheckpointHarness({
    workspace,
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
      () => undefined
    ],
    ...options
  })
  await h.run()
  const { checkpoints } = await h.checkpoints.list('loop-1')
  const best = checkpoints.find(({ roles }) => roles.includes('best'))
  if (!best) {
    throw new Error('no checkpoint is the best')
  }
  return { ...h, best, seq: best.reference.checkpoint }
}

const ALL = ['app.txt', 'attempt.txt', 'score.txt']

describe('loop checkpoints', () => {
  it('goes back to the best result and leaves everything else in a dirty worktree alone', async () => {
    const workspace = dirtyRepository()
    const { write } = workspace
    const h = createCheckpointHarness({
      workspace,
      policy: { recovery: 'automatic', explorationIterations: 1 },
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
        () => {
          write('score.txt', '95\n')
        },
        () => {
          expect(workspace.read('score.txt')).toBe('70\n')
          write('app.txt', 'better still\n')
          write('score.txt', '60\n')
        }
      ],
      measure: () => {
        // someone else's change lands between two iterations
        if (h.row().iterationsCompleted === 2) {
          write('colleague.txt', 'theirs, edited\n')
        }
      }
    })
    const index = workspace.git('ls-files', '--stage')
    const head = workspace.git('rev-parse', 'HEAD')
    await h.run()

    expect(h.row()).toMatchObject({ pauseReason: 'cap-iterations', iterationsCompleted: 4 })
    const { checkpoints, restores } = await h.checkpoints.list('loop-1')
    expect(restores).toMatchObject([
      { trigger: 'automatic', state: 'applied', files: ['app.txt', 'attempt.txt', 'score.txt'] }
    ])
    expect(workspace.git('ls-files', '--stage')).toBe(index)
    expect(workspace.git('rev-parse', 'HEAD')).toBe(head)
    expect(workspace.read('user.txt')).toBe('one staged\ntwo unstaged\n')
    expect(workspace.read('scratch.txt')).toBe('untracked\n')
    expect(workspace.read('colleague.txt')).toBe('theirs, edited\n')
    expect(workspace.git('status', '--short')).not.toContain('attempt.txt')

    const byRole = (role: 'baseline' | 'best' | 'latest') =>
      checkpoints.find(({ roles }) => roles.includes(role))?.metrics
    expect(byRole('baseline')).toMatchObject({ value: 100 })
    expect(byRole('best')).toMatchObject({ value: 60 })
    const verified = checkpoints.find(({ restoredFrom }) => restoredFrom !== null)
    expect(verified).toMatchObject({ metrics: { value: 70 }, standing: 'same' })
    expect(h.prompts[3]?.prompt).toContain('Quirky restored files of checkpoint')
  })

  it('pauses with a diff on a file a person also edited, then applies only what they pick', async () => {
    const workspace = dirtyRepository()
    const h = await regressed(
      {
        policy: { recovery: 'automatic' },
        measure: () => {
          if (workspace.read('app.txt') === 'worse\n') {
            workspace.write('app.txt', 'worse\nand my own line\n')
          }
        }
      },
      workspace
    )
    expect(h.row()).toMatchObject({ state: 'paused', pauseReason: 'checkpoint-recovery' })
    const [refused] = (await h.checkpoints.list('loop-1')).restores
    expect(refused).toMatchObject({ state: 'conflict', files: [] })
    expect(refused?.diff).toContain('-and my own line')
    expect(ALL.map(workspace.read)).toEqual([
      'worse\nand my own line\n',
      'made by the failed attempt\n',
      '90\n'
    ])

    const spent = h.row()
    const shown = await h.checkpoints.preview('loop-1', h.seq)
    expect(shown.files).toMatchObject([
      { path: 'app.txt', change: 'replace', owner: 'mixed', state: 'needs-consent' },
      { path: 'attempt.txt', change: 'remove', owner: 'loop', state: 'ready' },
      { path: 'score.txt', change: 'replace', owner: 'loop', state: 'ready' }
    ])
    const pick = { checkpoint: h.seq, token: shown.token }
    expect(await h.checkpoints.apply('loop-1', { ...pick, paths: ALL })).toMatchObject({
      state: 'conflict',
      reason: 'app.txt: it was also changed outside the loop'
    })
    expect(await h.checkpoints.apply('loop-1', { ...pick, paths: ['score.txt'] })).toMatchObject({
      state: 'applied',
      files: ['score.txt']
    })
    expect(ALL.map(workspace.read)).toEqual([
      'worse\nand my own line\n',
      'made by the failed attempt\n',
      '70\n'
    ])
    expect(await h.checkpoints.apply('loop-1', { ...pick, paths: ALL })).toMatchObject({
      state: 'conflict',
      reason: 'the files changed after the preview; preview the restore again'
    })
    expect(h.row()).toMatchObject({
      iterationsCompleted: spent.iterationsCompleted,
      activeMs: spent.activeMs,
      costUsd: spent.costUsd
    })
  })

  it("offers no change for someone else's file that a restore may never write", async () => {
    const workspace = dirtyRepository()
    const h = await regressed(
      {
        config: { protectedPaths: ['colleague.txt'] },
        measure: () => {
          if (workspace.read('app.txt') === 'worse\n') {
            workspace.write('colleague.txt', 'theirs, edited\n')
          }
        }
      },
      workspace
    )
    const { files, token } = await h.checkpoints.preview('loop-1', h.seq)
    expect(files.find(({ path }) => path === 'colleague.txt')).toEqual({
      path: 'colleague.txt',
      change: null,
      owner: 'other',
      state: 'kept',
      reason: 'it is a protected path'
    })
    const pick = { checkpoint: h.seq, token, paths: ['colleague.txt'], includeNotOwned: true }
    expect(await h.checkpoints.apply('loop-1', pick)).toMatchObject({
      state: 'conflict',
      reason: 'colleague.txt: it is a protected path'
    })
  })

  it('restores nothing by itself when another agent worked beside the loop', async () => {
    const workspace = dirtyRepository()
    const busy = createCheckpointHarness({
      workspace,
      policy: { recovery: 'automatic' },
      work: [
        () => workspace.write('score.txt', '70\n'),
        () => {
          workspace.write('score.txt', '90\n')
          busy.agents.rows = [
            {
              paneKey: 'tab-9:leaf-9',
              worktreeId: 'wt-1',
              state: 'done',
              receivedAt: busy.state.clock
            }
          ]
        },
        () => undefined
      ]
    })
    await busy.run()
    expect(busy.row().pauseReason).toBe('checkpoint-recovery')
    expect(busy.row().pauseDetail).toContain('also at work then: an agent (tab-9:leaf-9)')
    expect(workspace.read('score.txt')).toBe('90\n')
  })

  it('counts an agent it replaced itself as its own, also after a restart', async () => {
    const workspace = dirtyRepository()
    const h = createCheckpointHarness({
      workspace,
      config: { agents: TWO_AGENTS },
      policy: { recovery: 'automatic' },
      work: [
        () => workspace.write('score.txt', '70\n'),
        () => {
          workspace.write('score.txt', '90\n')
          h.agents.rows = [
            {
              paneKey: 'tab-0:leaf-0',
              worktreeId: 'wt-1',
              state: 'done',
              receivedAt: h.state.clock
            }
          ]
        },
        () => undefined
      ]
    })
    h.store.updateLoop('loop-1', { tabId: 'tab-7', paneKey: 'tab-7:leaf-7', ptyId: 'pty-7' })
    await h.run()
    expect(workspace.read('score.txt')).toBe('70\n')
  })

  it('never ranks a better score that breaks a constraint above the verified best', async () => {
    const workspace = dirtyRepository()
    const h = createCheckpointHarness({
      workspace,
      adaptive: {
        ...improve,
        constraints: [
          { id: 'valid', probe: { kind: 'command', command: 'valid', timeoutSeconds: 60 } }
        ]
      },
      work: [
        () => workspace.write('score.txt', '70\n'),
        () => {
          workspace.write('score.txt', '10\n')
          workspace.write('valid.txt', 'no\n')
        },
        () => undefined
      ]
    })
    await h.run()
    expect(h.row().pauseReason).toBe('checkpoint-recovery')
    const { checkpoints } = await h.checkpoints.list('loop-1')
    expect(checkpoints.at(-1)).toMatchObject({
      roles: ['latest'],
      metrics: { value: 10 },
      eligible: false,
      ineligibleReason: 'constraints not met: valid failed'
    })
    expect(checkpoints.find(({ roles }) => roles.includes('best'))?.metrics).toMatchObject({
      value: 70
    })
  })

  it('withdraws a best result that was restored exactly and could not be measured again', async () => {
    const workspace = dirtyRepository()
    let regressions = 0
    const h = await regressed(
      {
        policy: { recovery: 'automatic' },
        measure: () => {
          regressions += workspace.read('score.txt') === '90\n' ? 1 : 0
          return regressions > 0 ? '95' : undefined
        }
      },
      workspace
    )
    expect(h.row().pauseReason).toBe('checkpoint-recovery')
    expect(h.row().pauseDetail).toContain('its result was not reproduced')
    expect(workspace.read('score.txt')).toBe('70\n')
    const { checkpoints } = await h.checkpoints.list('loop-1')
    expect(checkpoints.find(({ withdrawnReason }) => withdrawnReason !== null)).toMatchObject({
      roles: [],
      metrics: { value: 70 },
      withdrawnReason: 'its result was not reproduced'
    })
  })

  it('puts back an interrupted restore, except where someone has edited since', async () => {
    const h = await regressed()
    const shown = await h.checkpoints.preview('loop-1', h.seq)
    // the process dies after the last file is written and before the restore is filed as done
    h.evidence.snapshotTree = async (target) => {
      if (h.workspace.read('score.txt') === '70\n') {
        throw new Error('killed')
      }
      return snapshotWorkingTree(target)
    }
    await expect(
      h.checkpoints.apply('loop-1', { checkpoint: h.seq, token: shown.token, paths: ALL })
    ).rejects.toThrow('killed')
    expect(h.workspace.read('score.txt')).toBe('70\n')
    h.workspace.write('app.txt', 'better\nedited after the crash\n')

    const next = createCheckpointHarness({
      workspace: h.workspace,
      database: h.database,
      profile: h.profile,
      work: [() => undefined]
    })
    await next.checkpoints.preview('loop-1', h.seq)
    expect((await next.checkpoints.list('loop-1')).restores).toMatchObject([
      { state: 'rolled-back', files: ALL, differs: ['app.txt'] }
    ])
    expect(ALL.map(h.workspace.read)).toEqual([
      'better\nedited after the crash\n',
      'made by the failed attempt\n',
      '90\n'
    ])
    expect(next.row().restoreEpoch).toBe(0)
  })

  it('puts every file back when one changes while the restore is being written', async () => {
    const workspace = dirtyRepository()
    const h = await regressed(
      { askEditors: () => workspace.write('score.txt', 'typed just now\n') },
      workspace
    )
    const { token } = await h.checkpoints.preview('loop-1', h.seq)
    expect(
      await h.checkpoints.apply('loop-1', { checkpoint: h.seq, token, paths: ALL })
    ).toMatchObject({ state: 'rolled-back', differs: [] })
    expect(ALL.map(workspace.read)).toEqual([
      'worse\n',
      'made by the failed attempt\n',
      'typed just now\n'
    ])
  })

  it('never writes a protected path, whoever changed it', async () => {
    const h = await regressed()
    await h.service.edit('loop-1', { protectedPaths: ['score.txt'] })
    const { files, token } = await h.checkpoints.preview('loop-1', h.seq)
    expect(files.at(-1)).toMatchObject({ path: 'score.txt', owner: 'loop', state: 'blocked' })
    expect(
      await h.checkpoints.apply('loop-1', {
        checkpoint: h.seq,
        token,
        paths: ALL,
        includeNotOwned: true
      })
    ).toMatchObject({ state: 'conflict', reason: 'score.txt: it is a protected path' })
    expect(ALL.map(h.workspace.read)).toEqual(['worse\n', 'made by the failed attempt\n', '90\n'])
  })

  it('does not write over text an open editor has not saved', async () => {
    const h = await regressed({ askEditors: () => ['app.txt'] })
    const { token } = await h.checkpoints.preview('loop-1', h.seq)
    expect(
      await h.checkpoints.apply('loop-1', { checkpoint: h.seq, token, paths: ALL })
    ).toMatchObject({
      state: 'conflict',
      reason: 'an open editor may hold unsaved text: app.txt'
    })
    expect(h.workspace.read('score.txt')).toBe('90\n')
  })

  it('takes turns with a chat undo on the same files, and yields to what the undo wrote', async () => {
    const h = await regressed()
    const { token } = await h.checkpoints.preview('loop-1', h.seq)
    const undoMayFinish = Promise.withResolvers<void>()
    const undoStarted = Promise.withResolvers<void>()
    // stands in for the native chat's turn undo, which holds the same fence
    const undo = workspaceRestoreFence.runRestore(h.workspace.root, async () => {
      undoStarted.resolve()
      await undoMayFinish.promise
      expect(h.workspace.read('score.txt')).toBe('90\n')
      h.workspace.write('app.txt', 'undone by the chat\n')
    })
    await undoStarted.promise
    const restore = h.checkpoints.apply('loop-1', { checkpoint: h.seq, token, paths: ALL })
    await vi.waitFor(() => expect(h.checkpoints.mustSettle('loop-1')).toBe(true))
    await expect(h.service.resume('loop-1')).rejects.toThrow('still running')
    undoMayFinish.resolve()
    await undo
    expect(await restore).toMatchObject({
      state: 'conflict',
      reason: 'the files changed after the preview; preview the restore again'
    })
    expect(ALL.map(h.workspace.read)).toEqual([
      'undone by the chat\n',
      'made by the failed attempt\n',
      '90\n'
    ])
  })

  it('refuses a reference and a late measurement from before a restore', async () => {
    const h = await regressed()
    const late = h.store.listObservations('loop-1').slice(-1)
    const before = h.best.reference
    const { token } = await h.checkpoints.preview('loop-1', h.seq)
    await h.checkpoints.apply('loop-1', { checkpoint: h.seq, token, paths: ALL })

    expect(h.store.recordObservations('loop-1', late, before.epoch)).toEqual([])
    const now = await h.checkpoints.list('loop-1')
    const live = now.checkpoints.find(({ reference }) => reference.checkpoint === h.seq) ?? null
    expect(staleReferenceReason(before, live)).toBe('the files were restored since it was named')

    // the restored files are measured again before the loop does anything else
    const observed = h.store.listObservations('loop-1').length
    await h.run()
    expect(h.store.listObservations('loop-1').length).toBeGreaterThan(observed + 1)
    const { checkpoints } = await h.checkpoints.list('loop-1')
    expect(checkpoints.find(({ restoredFrom }) => restoredFrom === h.seq)).toMatchObject({
      metrics: { value: 70 },
      parent: { checkpoint: h.seq }
    })
  })

  it('restores named outputs of a folder without git, and says what it cannot bring back', async () => {
    const folder = createWorkspace('folder', { 'score.txt': '100\n', 'app.txt': 'start\n' })
    const h = await regressed({ policy: { outputs: ['score.txt', 'app.txt'] } }, folder)
    const list = await h.checkpoints.list('loop-1')
    expect(list.checkpoints[0]?.recovery).toEqual({
      state: 'partial',
      reasons: ['only the named outputs are kept; other files in this folder are not']
    })
    const artifacts = join(h.profile, 'artifacts')
    const [directory = ''] = readdirSync(artifacts)
    rmSync(join(artifacts, directory, sha256Of('better\n')))

    const shown = await h.checkpoints.preview('loop-1', h.seq)
    expect(shown.recovery.reasons).toContain('the saved copy of app.txt is missing')
    expect(shown.files).toMatchObject([
      { path: 'app.txt', state: 'blocked', reason: 'its saved copy is missing or damaged' },
      { path: 'score.txt', state: 'ready' }
    ])
    const pick = { checkpoint: h.seq, token: shown.token }
    expect(
      await h.checkpoints.apply('loop-1', { ...pick, paths: ['app.txt', 'score.txt'] })
    ).toMatchObject({ state: 'conflict' })
    expect(folder.read('score.txt')).toBe('90\n')
    expect(await h.checkpoints.apply('loop-1', { ...pick, paths: ['score.txt'] })).toMatchObject({
      state: 'applied'
    })
    expect(ALL.map(folder.read)).toEqual(['worse\n', 'made by the failed attempt\n', '70\n'])

    const copy = await h.checkpoints.export('loop-1', h.seq)
    expect(copy.missing).toEqual(['app.txt'])
    expect(readFileSync(join(copy.path, 'score.txt'), 'utf8')).toBe('70\n')
  })

  it('copies a checkpoint out without touching the workspace, and lists what no copy undoes', async () => {
    const workspace = dirtyRepository()
    const h = await regressed(
      {
        work: [
          () => workspace.write('score.txt', '70\n'),
          () => {
            workspace.write('score.txt', '90\n')
            workspace.git('commit', '-q', '-m', 'the agent committed', 'score.txt')
          },
          () => undefined
        ]
      },
      workspace
    )
    await h.checkpoints.recordEffect('loop-1', 'deployed the preview site')
    const status = workspace.git('status', '--short')
    const copy = await h.checkpoints.export('loop-1', h.seq)
    expect(copy.missing).toEqual([])
    expect(readFileSync(join(copy.path, 'score.txt'), 'utf8')).toBe('70\n')
    expect(readFileSync(join(copy.path, 'scratch.txt'), 'utf8')).toBe('untracked\n')
    expect(existsSync(join(copy.path, '.git'))).toBe(false)
    expect(workspace.git('status', '--short')).toBe(status)
    expect((await h.checkpoints.preview('loop-1', h.seq)).effects).toMatchObject([
      { kind: 'commit', iteration: { n: 2 } },
      { kind: 'reported', description: 'deployed the preview site' }
    ])
  })

  it('stops asking before a restore only for a caller who names itself while the agent works', async () => {
    const checkpoints = { version: 1, explorationIterations: 0, recovery: 'automatic' } as const
    const nameless = { kind: 'local-cli', paneKey: null, terminalHandle: null } as const
    const edits: Promise<PromiseSettledResult<unknown>[]>[] = []
    const h = createCheckpointHarness({
      workspace: createWorkspace('git', { 'score.txt': '1\n', 'valid.txt': 'yes\n' }),
      work: [
        () => {
          const editing = (['local-cli', 'desktop'] as const).map((kind) =>
            h.service.edit('loop-1', { checkpoints }, {}, { ...nameless, kind })
          )
          edits.push(Promise.allSettled(editing))
        }
      ]
    })
    await h.run()
    expect(await edits[0]).toMatchObject([
      { status: 'rejected', reason: { code: 'loop_limit_refused' } },
      { status: 'fulfilled' }
    ])
  })

  it("lets a person settle a paused loop's files, but not the agent that made them", async () => {
    const h = await regressed()
    const explored = h.row().exploredThrough
    const own = { kind: 'local-cli', paneKey: h.row().paneKey, terminalHandle: null } as const
    const refused = expect.objectContaining({ code: 'loop_limit_refused' })
    const { token } = await h.checkpoints.preview('loop-1', h.seq)
    const selection = { checkpoint: h.seq, token, paths: ALL }
    await expect(h.checkpoints.keepCurrent('loop-1', own)).rejects.toEqual(refused)
    await expect(h.checkpoints.apply('loop-1', selection, own)).rejects.toEqual(refused)
    await expect(h.checkpoints.recordEffect('loop-1', 'deployed', own)).rejects.toEqual(refused)
    await expect(h.service.resume('loop-1', {}, own)).rejects.toEqual(refused)
    expect(h.row()).toMatchObject({ state: 'paused', exploredThrough: explored })
    expect(await h.checkpoints.list('loop-1')).toMatchObject({ restores: [], effects: [] })
    expect(h.workspace.read('score.txt')).toBe('90\n')

    const person = { ...own, paneKey: null }
    await h.checkpoints.keepCurrent('loop-1', person)
    expect(h.row().exploredThrough).toBeGreaterThan(explored)
    await h.checkpoints.recordEffect('loop-1', 'deployed', person)
    const phone = { ...person, kind: 'paired-device' } as const
    expect(await h.checkpoints.apply('loop-1', selection, phone)).toMatchObject({
      state: 'applied'
    })
  })

  it('lets the agent record what it did elsewhere while it works', async () => {
    const workspace = dirtyRepository()
    const recorded: Promise<unknown>[] = []
    const h = createCheckpointHarness({
      workspace,
      work: [
        () => {
          const { paneKey } = h.row()
          const own = { kind: 'local-cli', paneKey, terminalHandle: null } as const
          recorded.push(h.checkpoints.recordEffect('loop-1', 'deployed', own))
        }
      ]
    })
    await h.run()
    await Promise.all(recorded)
    expect((await h.checkpoints.list('loop-1')).effects).toMatchObject([
      { description: 'deployed' }
    ])
  })

  it('leaves the checkpoints of a Standard loop to anyone who can use it', async () => {
    const h = await regressed()
    await h.service.edit('loop-1', { adaptive: null })
    const own = { kind: 'local-cli', paneKey: h.row().paneKey, terminalHandle: null } as const
    const { token } = await h.checkpoints.preview('loop-1', h.seq)
    const selection = { checkpoint: h.seq, token, paths: ALL }
    expect(await h.checkpoints.apply('loop-1', selection, own)).toMatchObject({ state: 'applied' })
    await h.checkpoints.keepCurrent('loop-1', own)
    await h.checkpoints.recordEffect('loop-1', 'deployed', own)
  })

  it('lets the files of a loop that ended a month ago go', async () => {
    const h = await regressed()
    const refs = () => h.workspace.git('for-each-ref', 'refs/quirky/loop-checkpoints')
    expect(refs()).not.toBe('')
    await h.service.stop('loop-1', 'now')
    await h.recording.checkpoints.releaseEnded()
    expect(refs()).not.toBe('')

    h.state.clock += ENDED_LOOP_FILES_KEPT_MS + 1
    await h.recording.checkpoints.releaseEnded()
    expect(refs()).toBe('')
    const { checkpoints } = await h.checkpoints.list('loop-1')
    expect(checkpoints.length).toBeGreaterThan(0)
    expect(new Set(checkpoints.map(({ recovery }) => recovery.state))).toEqual(new Set(['none']))
  })

  it('is off by default and needs an objective to compare results by', async () => {
    const workspace = dirtyRepository()
    const h = createCheckpointHarness({
      workspace,
      config: { checkpoints: undefined },
      work: [() => workspace.write('score.txt', '70\n'), () => workspace.write('score.txt', '90\n')]
    })
    await h.run()
    expect(h.row().pauseReason).toBe('cap-iterations')
    expect((await h.checkpoints.list('loop-1')).checkpoints).toEqual([])
    expect(workspace.git('for-each-ref', 'refs/quirky/loop-checkpoints')).toBe('')

    const checkpoints = { version: 1, explorationIterations: 2, recovery: 'ask' } as const
    expect((await h.service.edit('loop-1', { checkpoints })).config.checkpoints).toEqual(
      checkpoints
    )
    expect((await h.service.edit('loop-1', { adaptive: null })).config).not.toHaveProperty(
      'checkpoints'
    )
    await expect(h.service.edit('loop-1', { checkpoints })).rejects.toThrow('needs an objective')
  })
})
