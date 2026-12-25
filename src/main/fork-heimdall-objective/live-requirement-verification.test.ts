import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ObjectiveWorkspaceTarget } from './content-identity'
import { ObjectiveTreeReads } from './live-requirement-verification'
import { cleanupTemporaryDirectories } from './objective-temp-workspace-test-fixtures'

vi.mock('electron', () => ({}))

const temporaryDirectories: string[] = []

afterEach(async () => {
  vi.useRealTimers()
  await cleanupTemporaryDirectories(temporaryDirectories)
})

async function folder() {
  const workspacePath = await mkdtemp(join(tmpdir(), 'quirky-tree-reads-'))
  temporaryDirectories.push(workspacePath)
  const target: ObjectiveWorkspaceTarget = {
    kind: 'folder',
    executionHostId: 'local',
    workspacePath
  }
  await writeFile(join(workspacePath, 'one.ts'), 'one\n')
  const begun: string[] = []
  const held = Promise.withResolvers<void>()
  const reads = new ObjectiveTreeReads()
  return {
    workspacePath,
    reads,
    begun,
    release: held.resolve,
    hold: async () => {
      begun.push('held')
      await held.promise
      return target
    },
    /** Resolves the workspace and says who asked. */
    as: (name: string) => async () => {
      begun.push(name)
      return target
    }
  }
}

describe('reading the files of one objective', () => {
  it('shares one read among those who wait, and none that began before they asked', async () => {
    const { workspacePath, reads, begun, release, hold, as } = await folder()
    const first = reads.read('objective', hold)
    const second = reads.read('objective', as('second'))
    const third = reads.read('objective', as('third'))
    await reads.read('another objective', as('another'))
    expect(begun).toEqual(['held', 'another'])

    release()
    await first
    await writeFile(join(workspacePath, 'two.ts'), 'two\n')
    const later = await reads.read('objective', as('later'))
    expect(await third).toBe(await second)
    expect(await second).not.toBe(await first)
    expect(begun.filter((name) => name === 'third')).toEqual([])
    expect(later.tree?.map(({ path }) => path)).toEqual(['one.ts', 'two.ts'])
  })

  it('gives up for the one with a deadline only', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { reads, release, hold, as } = await folder()
    const patient = reads.read('objective', hold)
    const hurried = reads.read('objective', as('hurried'), 12_000)
    await vi.advanceTimersByTimeAsync(11_999)
    expect(vi.getTimerCount()).toBe(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(await hurried).toMatchObject({ tree: null, read: 'timed_out' })
    release()
    expect(await patient).toMatchObject({ read: 'yes', tree: [{ path: 'one.ts' }] })
  })

  it('counts the time of a read from when it began, and not from behind another one', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { reads, release, hold, as } = await folder()
    const first = reads.read('objective', hold)
    const own = Promise.withResolvers<void>()
    const queued = reads.read(
      'objective',
      async () => {
        await own.promise
        return as('queued')()
      },
      12_000
    )
    await vi.advanceTimersByTimeAsync(7_000)
    release()
    await first
    await vi.advanceTimersByTimeAsync(7_000)
    own.resolve()
    expect(await queued).toMatchObject({ read: 'yes' })
    expect(vi.getTimerCount()).toBe(0)

    const stuck = reads.read('objective', () => new Promise(() => {}), 12_000)
    await vi.advanceTimersByTimeAsync(12_000)
    expect(await stuck).toMatchObject({ read: 'timed_out' })
  })

  it('reads again after a failure', async () => {
    const { reads, as } = await folder()
    const gone = async () => {
      throw new Error('The workspace is gone')
    }
    expect(await reads.read('objective', gone)).toMatchObject({ tree: null, read: 'failed' })
    expect(await reads.read('objective', as('again'))).toMatchObject({ read: 'yes' })
  })
})
