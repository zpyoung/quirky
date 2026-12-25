import { afterEach, describe, expect, it, vi } from 'vitest'
import { createDependencyWaitHost } from './dependency-wait-test-host'
import { git } from './objective-git-test-fixtures'
import { cleanupTemporaryDirectories } from './objective-temp-workspace-test-fixtures'
import { planTask } from './requirement-tracking-test-host'

vi.mock('electron', () => ({}))
vi.mock('../fork-heimdall/orchestration/worker-dispatch-routing', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  inspectHeimdallWorkerTerminal: async () => ({ status: 'exited', exact: true })
}))

type Host = Awaited<ReturnType<typeof createDependencyWaitHost>>
const temporaryDirectories: string[] = []
const hosts: Host[] = []

afterEach(async () => {
  for (const host of hosts.splice(0)) {
    host.close()
  }
  await cleanupTemporaryDirectories(temporaryDirectories)
})

async function startedHost(): Promise<Host> {
  const host = await createDependencyWaitHost({
    workspace: 'git',
    plan: [planTask('a'), planTask('b')],
    temporaryDirectories
  })
  hosts.push(host)
  // every worker is on record, so one that ended counts as stopped
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: partial double; a session is only looked up by its dispatch.
  vi.spyOn(host.runtime, 'getOrchestrationDb').mockReturnValue({
    getDispatchContextById: () => undefined,
    getWorkerDispatch: (dispatchId: string) => {
      const record = host.objectiveStore.dispatchForId('watcher-1', dispatchId)
      return {
        worktree_id: record?.workspaceId,
        agent_terminal_handle: record?.terminalHandle
      }
    }
  } as unknown as ReturnType<typeof host.runtime.getOrchestrationDb>)
  await host.run()
  return host
}

function isResolvingConflict(host: Host, taskKey: string): boolean {
  return host.objectiveStore
    .listDispatches('watcher-1')
    .some((record) => record.taskKey === taskKey && record.state === 'resolving-conflict')
}

async function crashOnNextDispatch(host: Host): Promise<void> {
  expect((await host.tick({ crash: true })).action?.kind).toBe('dispatch-node')
  host.restart()
}

describe('ordinary objective redispatches', () => {
  it('never shows a task as failed when its first dispatch had no worker', async () => {
    const host = await createDependencyWaitHost({
      workspace: 'folder',
      plan: [planTask('a')],
      temporaryDirectories
    })
    hosts.push(host)
    const state = () => host.objectiveStore.project('watcher-1', host.ledger()).nodes[0].state
    await crashOnNextDispatch(host)
    host.setTurnBudget(0)
    await host.run()
    expect(state()).toBe('pending')

    host.setTurnBudget(100)
    await host.run()
    expect(host.runningTasks()).toEqual(['a'])
    expect(state()).toBe('dispatched')
  })

  it('starts one worker for a merge conflict when the host stops before the launch', async () => {
    const host = await startedHost()
    await host.finish('a', { files: { 'src/shared.ts': 'from a\n' } })
    await host.finish('b', { files: { 'src/shared.ts': 'from b\n' } })
    while (!isResolvingConflict(host, 'b')) {
      await host.tick()
    }
    await crashOnNextDispatch(host)
    await host.run()

    expect(host.dispatchesOf('b')).toHaveLength(2)
    expect(host.worker('b').prompt).toContain('CONFLICT')
    expect(host.worker('b').target.workspacePath).toBe(
      host.dispatchesOf('b')[0].target.workspacePath
    )
    await git(host.worker('b').target.workspacePath, ['reset', '--soft', 'feature/dependency'])
    await host.finish('b', { files: { 'src/shared.ts': 'from a and b\n' } })
    await host.run()
    expect(await host.enrolledFile('src/shared.ts')).toBe('from a and b')
  })

  it('keeps the spec and agent the owner chose when the host retries by itself', async () => {
    const host = await startedHost()
    await host.fail('a')
    await host.tick({
      answer: {
        kind: 'retry-node',
        taskKey: 'a',
        amendedSpec: 'Do what the owner said',
        agent: 'codex'
      }
    })
    await host.fail('a')
    await host.run()

    expect(host.dispatchesOf('a')).toHaveLength(3)
    const { action, prompt } = host.worker('a')
    expect(action).toMatchObject({ ownerAgent: 'codex' })
    expect(prompt).toContain('Do what the owner said')
  })
})
