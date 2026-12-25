import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ObjectivePlanTask } from '../../shared/fork-heimdall-objective/plan-schema'
import {
  createDependencyWaitHost,
  dependencyRequest,
  type TickResult
} from './dependency-wait-test-host'
import { gitText } from './objective-git-test-fixtures'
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

async function parallelHost(
  plan: ObjectivePlanTask[],
  options: Partial<Parameters<typeof createDependencyWaitHost>[0]> = {}
): Promise<Host> {
  const host = await createDependencyWaitHost({
    workspace: 'git',
    plan,
    temporaryDirectories,
    ...options
  })
  hosts.push(host)
  return host
}

const ABC = [planTask('a'), planTask('b'), planTask('c')]
const HALF = { 'src/a.ts': 'half of a\n' }

/** A and B run; A asks for B's file and stops. */
async function suspendA(host: Host): Promise<TickResult> {
  await host.run()
  await host.finish('a', { files: HALF, dependencyRequest: dependencyRequest('b', ['src/b.ts']) })
  return host.run()
}

describe('suspending a running objective task', () => {
  it('gives the slot to another task, then resumes once on the applied result', async () => {
    const host = await parallelHost(ABC)
    await host.run()
    expect(host.runningTasks()).toEqual(['a', 'b'])

    await suspendA(host)
    expect(host.runningTasks()).toEqual(['b', 'c'])
    expect(host.waits()).toMatchObject([
      { taskKey: 'a', providerTaskKey: 'b', state: 'waiting', isolated: true }
    ])
    // the half-done edits are saved, but not in the enrolled branch
    await expect(host.enrolledFile('src/a.ts')).rejects.toThrow()

    await host.finish('b', { files: { 'src/b.ts': 'b\n' } })
    await host.run()
    expect(host.dispatchesOf('a')).toHaveLength(2)
    const resumed = host.worker('a')
    expect(resumed.action).toMatchObject({
      evidenceKey: `${host.revisionId}:a:w1`,
      retryOf: `${host.revisionId}:a`
    })
    const inWorkspace = (path: string) =>
      gitText(resumed.target.workspacePath, ['show', `HEAD:${path}`])
    expect(await inWorkspace('src/a.ts')).toBe('half of a')
    expect(await inWorkspace('src/b.ts')).toBe('b')
    expect(resumed.prompt).toContain('The first half is done.')
    expect(resumed.prompt).toContain('src/a.ts')

    // leaving the carried file out would hide half of the change
    expect(await host.finish('a', { files: { 'src/a-rest.ts': 'rest\n' } })).toContain(
      'do-not-match-observed-changes'
    )
    await host.finish('a', {
      files: { 'src/a-rest.ts': 'rest\n' },
      filesModified: ['src/a.ts', 'src/a-rest.ts']
    })
    await host.finish('c', { files: { 'src/c.ts': 'c\n' } })
    await host.run()
    expect(await host.enrolledFile('src/a.ts')).toBe('half of a')
    expect(await host.enrolledFile('src/a-rest.ts')).toBe('rest')
    expect(await host.enrolledFile('src/c.ts')).toBe('c')
    expect(host.dispatchesOf('a')).toHaveLength(2)
    expect(host.waits()).toEqual([])
  })

  it('refuses a request that closes a cycle, directly or through a declared dependency', async () => {
    const host = await parallelHost([
      planTask('a'),
      planTask('b'),
      { ...planTask('c'), deps: ['a'] }
    ])
    await suspendA(host)
    expect(host.runningTasks()).toEqual(['b'])

    for (const provider of ['a', 'c']) {
      expect(
        await host.finish('b', { dependencyRequest: dependencyRequest(provider, ['src/x.ts']) })
      ).toContain('already waits for this task')
    }
    // the worker is still there and chooses another way
    await host.finish('b', { files: { 'src/b.ts': 'b\n' } })
    await host.run()
    expect(host.runningTasks()).toEqual(['a'])
    expect(host.dispatchesOf('b')).toHaveLength(1)
  })

  it('lets one of two simultaneous requests wait and asks about the other', async () => {
    const host = await parallelHost(ABC)
    await host.run()
    // both are checked before either is registered
    await host.finish('a', { files: HALF, dependencyRequest: dependencyRequest('b', ['src/b.ts']) })
    await host.finish('b', {
      files: { 'src/b.ts': 'half of b\n' },
      dependencyRequest: dependencyRequest('a', ['src/a.ts'])
    })
    await host.run()
    expect(host.runningTasks()).toEqual(['c'])
    expect(host.waits()).toMatchObject([
      { taskKey: 'a', state: 'waiting' },
      { taskKey: 'b', state: 'blocked', reason: 'dependency-cycle' }
    ])
    await host.finish('c', { files: { 'src/c.ts': 'c\n' } })
    const { action, held } = await host.run()
    expect(held).toBe('awaiting-approval')
    expect(action).toMatchObject({
      kind: 'resume-suspended-task',
      taskKey: 'b',
      problem: 'dependency-cycle'
    })

    host.approve(action)
    await host.run()
    expect(host.runningTasks()).toEqual(['b'])
    expect(host.worker('b').prompt).toContain('continue without a verified result')
    await host.finish('b', { filesModified: ['src/b.ts'] })
    await host.run()
    expect(host.runningTasks()).toEqual(['a'])
    await host.finish('a', { filesModified: ['src/a.ts'] })
    await host.run()
    expect(await host.enrolledFile('src/a.ts')).toBe('half of a')
    expect(host.dispatchesOf('a')).toHaveLength(2)
    expect(host.dispatchesOf('b')).toHaveLength(2)
  })

  it('asks the user when the provider is skipped, and keeps the edits after a refusal', async () => {
    const host = await parallelHost([planTask('a'), planTask('c'), planTask('b')])
    await host.run()
    expect(host.runningTasks()).toEqual(['a', 'c'])
    await host.finish('a', { files: HALF, dependencyRequest: dependencyRequest('b', ['src/b.ts']) })
    await host.tick()
    expect(host.waits()).toMatchObject([{ state: 'waiting' }])

    await host.tick({ answer: { kind: 'skip-node', taskKey: 'b', rationale: 'Not needed' } })
    await host.finish('c')
    const { action, held } = await host.run()
    expect(held).toBe('awaiting-approval')
    expect(action).toMatchObject({ kind: 'resume-suspended-task', problem: 'provider-removed' })

    host.approve(action, 'rejected')
    await host.run()
    expect(host.runningTasks()).toEqual([])
    const [suspended] = host.dispatchesOf('a')
    expect(await gitText(suspended.target.workspacePath, ['show', 'HEAD:src/a.ts'])).toBe(
      'half of a'
    )

    host.approve(action)
    await host.run()
    expect(host.dispatchesOf('a')).toHaveLength(2)
    expect(host.dispatchesOf('b')).toEqual([])
  })

  it('asks about the next suspended task after the first decision was refused', async () => {
    const host = await parallelHost([planTask('a'), planTask('c'), planTask('b')])
    await host.run()
    for (const taskKey of ['a', 'c']) {
      await host.finish(taskKey, { dependencyRequest: dependencyRequest('b', ['src/b.ts']) })
    }
    await host.tick()
    await host.tick()
    await host.tick({ answer: { kind: 'skip-node', taskKey: 'b', rationale: 'Not needed' } })
    const first = await host.run()
    expect(first.action).toMatchObject({ kind: 'resume-suspended-task', taskKey: 'a' })

    host.approve(first.action, 'rejected')
    const second = await host.run()
    expect(second.action).toMatchObject({ kind: 'resume-suspended-task', taskKey: 'c' })
    host.approve(second.action)
    await host.run()
    expect(host.runningTasks()).toEqual(['c'])
  })

  it('checks what an already applied provider left behind before it resumes the task', async () => {
    const host = await parallelHost(ABC)
    await host.run()
    await host.finish('b', { files: { 'src/b.ts': 'b\n' } })
    await host.run()
    await host.finish('a', { files: HALF, dependencyRequest: dependencyRequest('b', ['src/b.ts']) })
    await host.run()
    expect(host.dispatchesOf('a')).toHaveLength(2)

    // an applied provider that never made the file proves nothing
    await host.finish('a', {
      filesModified: ['src/a.ts'],
      dependencyRequest: dependencyRequest('b', ['src/b-types.ts'])
    })
    await host.finish('c')
    const { action, held } = await host.run()
    expect(held).toBe('awaiting-approval')
    expect(action).toMatchObject({ problem: 'provider-output-missing' })
    expect(host.dispatchesOf('a')).toHaveLength(2)
  })

  it('keeps waiting while a failed provider follows its own retry route', async () => {
    const host = await parallelHost([planTask('a'), planTask('b')])
    await suspendA(host)
    await host.fail('b')
    await host.run()
    expect(host.dispatchesOf('b')).toHaveLength(2)
    expect(host.runningTasks()).toEqual(['b'])
    await host.finish('b', { files: { 'src/b.ts': 'b\n' } })
    await host.run()
    expect(host.dispatchesOf('a')).toHaveLength(2)
  })

  it('does not resume on a provider that failed for good', async () => {
    const host = await parallelHost([planTask('a'), planTask('b')])
    let result = await suspendA(host)
    while (host.runningTasks().length > 0) {
      await host.fail('b')
      result = await host.run()
    }
    expect(result.held).toBe('node-retry-exhausted')
    expect(host.waits()).toMatchObject([{ taskKey: 'a', state: 'waiting' }])
    expect(host.dispatchesOf('a')).toHaveLength(1)
  })

  it('stops accepting requests from one task after its allowance is used', async () => {
    const host = await parallelHost([planTask('a'), planTask('b')])
    await host.run()
    await host.finish('b', { files: { 'src/b.ts': 'b\n' } })
    await host.run()
    const again = { dependencyRequest: dependencyRequest('b', ['src/b.ts']) }
    for (let request = 0; request < 3; request += 1) {
      expect(await host.finish('a', again)).toBeNull()
      await host.run()
    }
    expect(host.dispatchesOf('a')).toHaveLength(4)
    expect(host.worker('a').prompt).not.toContain('dependencyRequest')
    expect(await host.finish('a', again)).toContain('used all of its dependency requests')
  })

  it('keeps isolating other tasks when the cap drops to 1 during a wait', async () => {
    const host = await parallelHost(['a', 'x', 'b', 'c'].map((key) => planTask(key)))
    await host.run()
    await host.finish('a', { files: HALF, dependencyRequest: dependencyRequest('b', ['src/b.ts']) })
    host.payload.maxConcurrency = 1
    await host.run()
    expect(host.runningTasks()).toEqual(['x'])
    await host.finish('x', { files: { 'src/x.ts': 'x\n' } })
    await host.run()
    expect(host.runningTasks()).toEqual(['b'])
    await host.finish('b', { files: { 'src/b.ts': 'b\n' } })
    await host.run()
    expect(host.runningTasks()).toEqual(['a'])
    await host.fail('a')
    await host.run()
    await host.finish('a', { filesModified: ['src/a.ts'] })
    await host.run()
    expect(await host.enrolledFile('src/a.ts')).toBe('half of a')
    expect(await host.enrolledFile('src/b.ts')).toBe('b')
    // nothing waits any more, so the last task runs the way cap 1 always did
    expect(host.worker('c').target.workspacePath).toBe(host.root)
  })

  it('starts a task again at cap 1 after the host stopped before its launch', async () => {
    const host = await parallelHost(['a', 'x', 'b'].map((key) => planTask(key)))
    await host.run()
    await host.finish('a', { files: HALF, dependencyRequest: dependencyRequest('b', ['src/b.ts']) })
    host.payload.maxConcurrency = 1
    await host.finish('x', { files: { 'src/x.ts': 'x\n' } })
    let result = await host.tick({ crash: true })
    while (result.action?.kind !== 'dispatch-node') {
      result = await host.tick({ crash: true })
    }
    host.restart()
    await host.run()
    expect(host.runningTasks()).toEqual(['b'])
    expect(host.dispatchesOf('b')).toHaveLength(1)
  })

  it('changes nothing for an objective that did not opt in', async () => {
    const host = await parallelHost([planTask('a'), planTask('b')], {
      contract: { runtimeDependencies: undefined }
    })
    await host.run()
    expect(host.worker('a').prompt).not.toContain('dependencyRequest')
    expect(
      await host.finish('a', { dependencyRequest: dependencyRequest('b', ['src/b.ts']) })
    ).toContain('dependencyRequest')
    expect(host.waits()).toEqual([])
  })
})
