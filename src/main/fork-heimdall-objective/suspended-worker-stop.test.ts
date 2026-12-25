import { afterEach, describe, expect, it, vi } from 'vitest'
import { OBJECTIVE_SUSPENDED_WORKER_STOP_MS } from '../../shared/fork-heimdall-objective/dependency-wait-types'
import {
  createDependencyWaitHost,
  dependencyRequest,
  type TickResult
} from './dependency-wait-test-host'
import { gitText } from './objective-git-test-fixtures'
import { cleanupTemporaryDirectories } from './objective-temp-workspace-test-fixtures'
import { planTask } from './requirement-tracking-test-host'

const terminal = vi.hoisted(() => ({ status: 'unknown' }))

vi.mock('electron', () => ({}))
vi.mock('../fork-heimdall/orchestration/worker-dispatch-routing', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  inspectHeimdallWorkerTerminal: async () => ({ status: terminal.status, exact: true })
}))

type Host = Awaited<ReturnType<typeof createDependencyWaitHost>>
const temporaryDirectories: string[] = []
const hosts: Host[] = []

afterEach(async () => {
  vi.restoreAllMocks()
  terminal.status = 'unknown'
  for (const host of hosts.splice(0)) {
    host.close()
  }
  await cleanupTemporaryDirectories(temporaryDirectories)
})

/** A waits for B, but nothing proves that its worker ended. */
async function unstoppedHost(workspace: 'git' | 'folder') {
  const host = await createDependencyWaitHost({
    workspace,
    plan: [planTask('a'), planTask('b')],
    temporaryDirectories
  })
  hosts.push(host)
  await host.run()
  const { dispatchId } = host.worker('a')
  host.holdRelease(dispatchId, true)
  await host.finish('a', {
    files: { 'src/a.ts': 'half of a\n' },
    dependencyRequest: dependencyRequest('b', ['src/b.ts'])
  })
  await host.run()
  return { host, dispatchId }
}

function pass(milliseconds: number): void {
  const now = Date.now()
  vi.spyOn(Date, 'now').mockReturnValue(now + milliseconds)
}

function expectQuestion(result: TickResult): void {
  expect(result.held).toBe('awaiting-approval')
  expect(result.action).toMatchObject({
    kind: 'resume-suspended-task',
    problem: 'worker-not-stopped'
  })
}

describe('a suspended task whose worker is never seen to stop', () => {
  it('asks after a bounded time and keeps the unproven worker away from the new one', async () => {
    const { host } = await unstoppedHost('git')
    await host.finish('b', { files: { 'src/b.ts': 'b\n' } })
    expect((await host.run()).held).toBe('task-waiting-for-dependency')

    pass(OBJECTIVE_SUSPENDED_WORKER_STOP_MS)
    const question = await host.run()
    expectQuestion(question)

    terminal.status = 'live'
    host.approve(question.action)
    const again = await host.run()
    expectQuestion(again)
    expect(host.dispatchesOf('a')).toHaveLength(1)

    terminal.status = 'unknown'
    host.approve(again.action)
    await host.run()
    const [first, second] = host.dispatchesOf('a')
    expect(host.dispatchesOf('a')).toHaveLength(2)
    expect(second?.target.workspacePath).not.toBe(first?.target.workspacePath)
    expect(await gitText(host.worker('a').target.workspacePath, ['show', 'HEAD:src/a.ts'])).toBe(
      'half of a'
    )
    expect(host.worker('a').prompt).toContain('Applied result of b')
  })

  it('needs no answer once the worker is proven to have ended', async () => {
    const { host, dispatchId } = await unstoppedHost('git')
    await host.finish('b', { files: { 'src/b.ts': 'b\n' } })
    pass(OBJECTIVE_SUSPENDED_WORKER_STOP_MS)
    expectQuestion(await host.run())
    host.holdRelease(dispatchId, false)
    await host.run()
    expect(host.runningTasks()).toEqual(['a'])
  })

  it('frees a shared workspace that a dropped task still holds, but only when told', async () => {
    const { host } = await unstoppedHost('folder')
    pass(OBJECTIVE_SUSPENDED_WORKER_STOP_MS)
    await host.tick({ answer: { kind: 'skip-node', taskKey: 'a', rationale: 'Not needed' } })
    const question = await host.run()
    expectQuestion(question)
    expect(host.runningTasks()).toEqual([])

    host.approve(question.action)
    await host.run()
    expect(host.runningTasks()).toEqual(['b'])
    expect(host.waits()).toEqual([])
  })
})
