import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createDependencyWaitHost, dependencyRequest } from './dependency-wait-test-host'
import { cleanupTemporaryDirectories } from './objective-temp-workspace-test-fixtures'
import { planTask } from './requirement-tracking-test-host'

vi.mock('electron', () => ({}))

type Host = Awaited<ReturnType<typeof createDependencyWaitHost>>
const temporaryDirectories: string[] = []
const hosts: Host[] = []

afterEach(async () => {
  for (const host of hosts.splice(0)) {
    host.close()
  }
  await cleanupTemporaryDirectories(temporaryDirectories)
})

async function sharedHost(workspace: 'folder' | 'git', taskKeys: string[]): Promise<Host> {
  const host = await createDependencyWaitHost({
    workspace,
    plan: taskKeys.map((taskKey) => planTask(taskKey)),
    temporaryDirectories,
    contract: { maxConcurrency: 1 }
  })
  hosts.push(host)
  await host.run()
  return host
}

describe.each(['folder', 'git'] as const)('one shared %s workspace', (workspace) => {
  it('starts no second writer next to parked edits and asks what to do', async () => {
    const host = await sharedHost(workspace, ['a', 'b', 'c'])
    await host.finish('a', {
      files: { 'src/a.txt': 'half of a\n' },
      dependencyRequest: dependencyRequest('b', ['src/b.txt'])
    })
    const { action, held } = await host.run()
    expect(held).toBe('awaiting-approval')
    expect(action).toMatchObject({
      kind: 'resume-suspended-task',
      problem: 'isolation-unavailable'
    })
    expect(host.runningTasks()).toEqual([])

    host.restart()
    host.approve(action)
    await host.run()
    expect(host.runningTasks()).toEqual(['a'])
    expect(await readFile(join(host.root, 'src/a.txt'), 'utf8')).toBe('half of a\n')
    const { action: resumed, prompt } = host.worker('a')
    expect(resumed.retryOf).toBe(`${host.revisionId}:a`)
    expect(prompt).toContain('continue without a verified result')

    await host.finish('a', { filesModified: ['src/a.txt'] })
    await host.run()
    expect(host.runningTasks()).toEqual(['b'])
    expect(host.dispatchesOf('a')).toHaveLength(2)
  })

  it('starts no other writer after the task was dropped while its worker still writes', async () => {
    const host = await sharedHost(workspace, ['a', 'b'])
    const { dispatchId } = host.worker('a')
    host.holdRelease(dispatchId, true)
    await host.finish('a', {
      files: { 'src/a.txt': 'half of a\n' },
      dependencyRequest: dependencyRequest('b', ['src/b.txt'])
    })
    await host.run()
    await host.tick({ answer: { kind: 'skip-node', taskKey: 'a', rationale: 'Not needed' } })
    await host.run()
    expect(host.runningTasks()).toEqual([])

    host.holdRelease(dispatchId, false)
    await host.run()
    expect(host.runningTasks()).toEqual(['b'])
    expect(host.waits()).toEqual([])
  })

  it('still owes the edits of a dropped task when the owner adds it again', async () => {
    const host = await sharedHost(workspace, ['a', 'b'])
    await host.finish('a', {
      files: { 'src/a.txt': 'half of a\n' },
      dependencyRequest: dependencyRequest('b', ['src/b.txt'])
    })
    await host.run()
    await host.tick({ answer: { kind: 'skip-node', taskKey: 'a', rationale: 'Not needed' } })
    await host.run()
    await host.finish('b', { files: { 'src/b.txt': 'b\n' } })
    await host.tick()
    const patch = {
      digest: 'a-again',
      attestation: 'Needed after all',
      upsertTasks: [planTask('a')],
      dropTaskKeys: []
    }
    const added = await host.tick({
      answer: {
        kind: 'amend-plan',
        revisionId: host.revisionId,
        attestation: 'Needed after all',
        patch
      }
    })
    expect(added.outcome).toMatchObject({ effect: 'landed' })
    await host.run()

    expect(host.dispatchesOf('a')).toHaveLength(2)
    expect(await host.finish('a')).toContain('src/a.txt')
    expect(await host.finish('a', { filesModified: ['src/a.txt', 'src/b.txt'] })).toBeNull()
  })

  it('resumes in place on an applied result once the worker stopped', async () => {
    const host = await sharedHost(workspace, ['b', 'a', 'c'])
    await host.finish('b', { files: { 'src/b.txt': 'b\n' } })
    await host.run()
    const { dispatchId } = host.worker('a')
    host.holdRelease(dispatchId, true)
    await host.finish('a', {
      files: { 'src/a.txt': 'half of a\n' },
      dependencyRequest: dependencyRequest('b', ['src/b.txt'])
    })
    expect((await host.run()).held).toBe('task-waiting-for-dependency')
    expect(host.runningTasks()).toEqual([])

    host.holdRelease(dispatchId, false)
    await host.run()
    expect(host.runningTasks()).toEqual(['a'])
    expect(host.worker('a').prompt).toContain('src/b.txt')
    expect(host.dispatchesOf('a')).toHaveLength(2)
  })
})
