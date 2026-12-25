import { lstatSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createWorktreeCopiedPaths } from '../ipc/worktree-symlinks'
import { temporaryDirectory } from './loop-checkpoint.test-support'
import { closeHarnessDatabases } from './loop-driver.test-support'
import {
  connect,
  createRaceWorld,
  FILES,
  filesIn,
  LOOP,
  removeCheckpointDirectories,
  scores,
  scoring,
  type WorkerScript
} from './loop-race.test-support'

afterEach(() => {
  closeHarnessDatabases()
  removeCheckpointDirectories()
})

const SHARED = 'node_modules/dep/index.js'

/** A loop in a linked worktree that shares `node_modules` with the primary checkout, as Quirky sets it up. */
function sharingHost(...scripts: WorkerScript[]) {
  const world = createRaceWorld({
    // such a rule names only folders, so git shows the link
    files: { ...FILES, '.gitignore': 'node_modules/\n' },
    scripts,
    config: { adaptive: scoring }
  })
  const { root: primary, git, write, read } = world.workspace
  write(SHARED, 'shared\n')
  const root = join(temporaryDirectory('linked'), 'loop')
  git('worktree', 'add', '-q', '-b', 'loop', root)
  symlinkSync(join(primary, 'node_modules'), join(root, 'node_modules'))
  world.workspace = { ...world.workspace, ...filesIn(root), root }
  const host = connect(world)
  const { createManagedWorktree } = host.worktreeRuntime
  host.worktreeRuntime.createManagedWorktree = async (request) => {
    const created = await createManagedWorktree(request)
    await createWorktreeCopiedPaths(primary, created.worktree.path, ['node_modules'])
    return created
  }
  return { host, root, readShared: () => read(SHARED) }
}

describe('a race in a worktree that shares folders with the primary checkout', () => {
  it('gives every worker a copy, and applies its result beside the link', async () => {
    let written = (): void => undefined
    const isWritten = new Promise<void>((resolve) => {
      written = resolve
    })
    let seenByOther = ''
    const { host, root, readShared } = sharingHost(
      (hands) => {
        hands.write(SHARED, 'lane 1\n')
        written()
        return scores(60)(hands)
      },
      async (hands) => {
        await isWritten
        seenByOther = hands.read(SHARED)
        return scores(80)(hands)
      }
    )
    expect(await host.race()).toMatchObject({ state: 'applied', reason: null })
    expect([seenByOther, readShared()]).toEqual(['shared\n', 'shared\n'])
    expect(filesIn(root).read('score.txt')).toBe('60\n')
    expect(lstatSync(join(root, 'node_modules')).isSymbolicLink()).toBe(true)
    expect(host.races.views(LOOP, 1)[0]?.retained).toEqual([])
  })
})
