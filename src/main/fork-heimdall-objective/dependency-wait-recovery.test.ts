import { renameSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { decideObjective } from '../../shared/fork-heimdall-objective/decision'
import type { ObjectivePlanTask } from '../../shared/fork-heimdall-objective/plan-schema'
import {
  createDependencyWaitHost,
  dependencyRequest,
  type TickResult
} from './dependency-wait-test-host'
import { commitAll, git, gitText } from './objective-git-test-fixtures'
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

const REQUEST_B = { dependencyRequest: dependencyRequest('b', ['src/b.ts']) }
const B_DONE = { files: { 'src/b.ts': 'b\n' } }

async function parallelHost(
  plan: ObjectivePlanTask[] = [planTask('a'), planTask('b')],
  capabilities: Parameters<typeof createDependencyWaitHost>[0]['capabilities'] = {}
) {
  const host = await createDependencyWaitHost({
    workspace: 'git',
    plan,
    temporaryDirectories,
    capabilities
  })
  hosts.push(host)
  await host.run()
  return host
}

/** A waits for B with half of its work done. */
async function suspendedHost(plan?: ObjectivePlanTask[]) {
  const host = await parallelHost(plan)
  await host.finish('a', { files: { 'src/a.ts': 'half of a\n' }, ...REQUEST_B })
  await host.run()
  return host
}

/** B is applied, so the next tick wakes A and starts it. */
async function resumableHost() {
  const host = await suspendedHost()
  await host.finish('b', B_DONE)
  expect((await host.tick()).action?.kind).toBe('ingest-report')
  expect((await host.tick()).action?.kind).toBe('apply-node')
  return host
}

function claimAgain(host: Host): boolean {
  return host.objectiveStore.dependencyWaits.claim(`${host.revisionId}:a:w1`, 'another-attempt', 1)
}

async function commitOwnEdit(host: Host): Promise<void> {
  await writeFile(join(host.root, 'src/a.ts'), 'from the owner\n')
  await commitAll(host.root, 'Own edit')
}

async function ownerIsAskedAboutConflict(host: Host): Promise<void> {
  expect(decideObjective(await host.read(), host.ledger(), true)).toMatchObject({
    deviation: {
      kind: 'node-failed',
      taskKey: 'a',
      summary: expect.stringContaining('Paths: src/a.ts')
    }
  })
}

/** Also after the clean start failed by itself: its automatic retry must not bring the edits back. */
async function startsOverAndFinishes(host: Host): Promise<void> {
  const before = host.dispatchesOf('a').length
  await host.tick({ answer: { kind: 'retry-node', taskKey: 'a' } })
  await host.fail('a')
  await host.run()
  const retries = host.dispatchesOf('a').slice(before)
  expect(retries).toHaveLength(2)
  for (const { prompt, target } of retries) {
    expect(prompt).not.toContain('RESUMED TASK')
    expect(await gitText(target.workspacePath, ['show', 'HEAD:src/a.ts'])).toBe('from the owner')
  }
  await host.finish('a', { files: { 'src/a.ts': 'both\n' } })
  await host.tick()
  await host.tick()
  expect(await host.enrolledFile('src/a.ts')).toBe('both')
}

async function untilApproval(host: Host): Promise<TickResult> {
  const result = await host.run()
  expect(result.held).toBe('awaiting-approval')
  return result
}

describe('suspended objective tasks across restarts and lost authority', () => {
  it('resumes once however often the host restarts around the wait', async () => {
    const host = await parallelHost()
    await host.finish('a', { files: { 'src/a.ts': 'half of a\n' }, ...REQUEST_B })
    host.restart()
    await host.tick()
    host.restart()
    await host.run()
    expect(host.waits()).toMatchObject([{ taskKey: 'a', state: 'waiting' }])
    expect(host.dispatchesOf('a')).toHaveLength(1)

    await host.finish('b', B_DONE)
    host.restart()
    await host.run()
    host.restart()
    await host.run()
    expect(host.dispatchesOf('a')).toHaveLength(2)
    expect(host.dispatchesOf('b')).toHaveLength(1)
    expect(claimAgain(host)).toBe(false)
  })

  it('resumes once on a result that came before the request, also after a restart', async () => {
    const host = await parallelHost()
    await host.finish('b', B_DONE)
    await host.run()
    await host.finish('a', { files: { 'src/a.ts': 'half of a\n' }, ...REQUEST_B })
    host.restart()
    await host.run()
    host.restart()
    await host.run()
    expect(host.dispatchesOf('a')).toHaveLength(2)
    expect(host.worker('a').prompt).toContain('src/b.ts')
    expect(claimAgain(host)).toBe(false)
  })

  it('starts one worker when the host stops between the claim and the launch', async () => {
    const host = await resumableHost()
    expect((await host.tick({ crash: true })).action).toMatchObject({ taskKey: 'a' })
    expect(host.waits()).toEqual([])
    host.restart()
    await host.run()

    expect(host.dispatchesOf('a')).toHaveLength(2)
    const resumed = host.worker('a')
    expect(resumed.prompt).toContain('The first half is done.')
    expect(await gitText(resumed.target.workspacePath, ['show', 'HEAD:src/a.ts'])).toBe('half of a')
    await host.finish('a', { filesModified: ['src/a.ts'] })
    await host.run()
    expect(await host.enrolledFile('src/a.ts')).toBe('half of a')
  })

  it('restores conflicting edits again when the host stops before their worker starts', async () => {
    const host = await suspendedHost()
    await host.finish('b', { files: { 'src/a.ts': 'from b\n', 'src/b.ts': 'b\n' } })
    await host.tick()
    await host.tick()
    expect((await host.tick({ crash: true })).action).toMatchObject({ taskKey: 'a' })
    host.restart()
    let retry = await host.tick({ crash: true })
    while (retry.action?.kind !== 'dispatch-node') {
      retry = await host.tick({ crash: true })
    }
    host.restart()
    await host.run()

    expect(host.dispatchesOf('a')).toHaveLength(2)
    const { target, prompt } = host.worker('a')
    expect(prompt).toContain('CONFLICT')
    expect(await gitText(target.workspacePath, ['show', 'HEAD:src/a.ts'])).toBe('half of a')
  })

  it("lets the owner's retry use a wake that the host could not turn into a worker", async () => {
    const host = await resumableHost()
    const repository = join(host.root, '.git')
    for (let resume = 0; resume < 3; resume += 1) {
      const { outcome } = await host.tick({
        beforeExecute: () => renameSync(repository, `${repository}-gone`)
      })
      renameSync(`${repository}-gone`, repository)
      expect(outcome).toMatchObject({ effect: 'not-landed' })
    }
    expect((await host.run()).held).toBe('node-retry-exhausted')

    await host.tick({ answer: { kind: 'retry-node', taskKey: 'a' } })
    expect(host.worker('a').prompt).toContain('The first half is done.')
    expect(claimAgain(host)).toBe(false)
  })

  it('resumes under the approval the task was started with', async () => {
    const host = await parallelHost(undefined, { implement: 'gated' })
    const approved: string[] = []
    const approveAll = async () => {
      let result = await host.run()
      while (result.held === 'awaiting-approval' && result.action) {
        approved.push(
          `${result.action.kind}:${'taskKey' in result.action && result.action.taskKey}`
        )
        host.approve(result.action)
        result = await host.run()
      }
    }
    await approveAll()
    await host.finish('a', { files: { 'src/a.ts': 'half of a\n' }, ...REQUEST_B })
    await host.finish('b', B_DONE)
    await approveAll()
    expect(host.dispatchesOf('a')).toHaveLength(2)
    expect(approved.filter((approval) => approval === 'dispatch-node:a')).toHaveLength(1)
  })

  it("keeps the owner's correction of the task through the suspension", async () => {
    const host = await parallelHost()
    while (host.runningTasks().includes('a')) {
      await host.fail('a')
      await host.run()
    }
    const amendedSpec = 'Use the new layout'
    await host.tick({ answer: { kind: 'retry-node', taskKey: 'a', amendedSpec } })
    await host.finish('a', { files: { 'src/a.ts': 'half of a\n' }, ...REQUEST_B })
    await host.finish('b', B_DONE)
    await host.run()
    expect(host.worker('a').prompt).toContain('RESUMED TASK')
    expect(host.worker('a').prompt).toContain(amendedSpec)
  })

  it('neither wakes nor resumes a task without the lease', async () => {
    const host = await resumableHost()
    host.setLeaseHeld(false)
    await expect(host.tick()).rejects.toThrow('lease-lost')
    expect(host.waits()).toMatchObject([{ state: 'waiting' }])

    host.setLeaseHeld(true)
    await expect(host.tick({ beforeExecute: () => host.setLeaseHeld(false) })).rejects.toThrow(
      'lease-lost'
    )
    expect(host.waits()).toMatchObject([{ state: 'woken' }])
    expect(host.dispatchesOf('a')).toHaveLength(1)

    // the host that takes the lease over reads the same wake
    host.restart()
    host.setLeaseHeld(true)
    await host.run()
    expect(host.dispatchesOf('a')).toHaveLength(2)
  })

  it('keeps the slot and the task until the asking worker has stopped writing', async () => {
    const host = await parallelHost([planTask('a'), planTask('b'), planTask('c')])
    const { dispatchId } = host.worker('a')
    host.holdRelease(dispatchId, true)
    await host.finish('a', { files: { 'src/a.ts': 'half of a\n' }, ...REQUEST_B })
    await host.run()
    expect(host.runningTasks()).toEqual(['b'])

    await host.finish('b', B_DONE)
    await host.run()
    expect(host.dispatchesOf('a')).toHaveLength(1)
    expect(host.waits()).toMatchObject([{ state: 'waiting', workerStoppedAtMs: null }])

    host.holdRelease(dispatchId, false)
    await host.run()
    expect(host.runningTasks()).toEqual(['a', 'c'])
    expect(host.dispatchesOf('a')).toHaveLength(2)
  })

  it('asks before it resumes on a branch that no longer contains the base of the edits', async () => {
    const host = await suspendedHost()
    await git(host.root, ['commit', '--amend', '--allow-empty', '-m', 'Rewritten base'])
    const { action } = await untilApproval(host)
    expect(action).toMatchObject({ kind: 'resume-suspended-task', problem: 'base-superseded' })
    expect(host.dispatchesOf('a')).toHaveLength(1)
    expect(claimAgain(host)).toBe(false)

    // the new base is accepted, not the missing result
    host.approve(action)
    await host.run()
    expect(host.waits()).toMatchObject([{ state: 'waiting', reason: null }])
    await host.finish('b', B_DONE)
    await host.run()
    const { target } = host.worker('a')
    const enrolledHead = await gitText(host.root, ['rev-parse', 'HEAD'])
    expect(await gitText(target.workspacePath, ['merge-base', 'HEAD', enrolledHead])).toBe(
      enrolledHead
    )
    expect(await gitText(target.workspacePath, ['show', 'HEAD:src/a.ts'])).toBe('half of a')
  })

  it('hands a resumed task both sides when the provider changed the same file', async () => {
    const host = await suspendedHost()
    await host.finish('b', { files: { 'src/a.ts': 'from b\n', 'src/b.ts': 'b\n' } })
    await host.run()
    const { target, prompt } = host.worker('a')
    expect(prompt).toContain('CONFLICT')
    expect(await gitText(target.workspacePath, ['show', 'HEAD:src/a.ts'])).toBe('half of a')
    expect(await host.enrolledFile('src/a.ts')).toBe('from b')
  })

  it("asks when the saved edits conflict with the owner's own commit, then starts over", async () => {
    const host = await suspendedHost()
    const [{ target }] = host.dispatchesOf('a')
    await commitOwnEdit(host)
    await host.finish('b', B_DONE)
    await host.tick()
    await host.tick()
    expect(await host.tick()).toMatchObject({
      action: { kind: 'dispatch-node', taskKey: 'a' },
      outcome: { effect: 'not-landed', reason: expect.stringContaining('src/a.ts') }
    })
    expect(host.dispatchesOf('a')).toHaveLength(1)
    await ownerIsAskedAboutConflict(host)
    // the failed worktree is all that keeps the edits
    expect(await gitText(target.workspacePath, ['show', 'HEAD:src/a.ts'])).toBe('half of a')
    await startsOverAndFinishes(host)
  })

  it("asks about the owner's commit also when the host stopped before it recorded that", async () => {
    const host = await suspendedHost()
    await commitOwnEdit(host)
    await host.finish('b', B_DONE)
    await host.tick()
    await host.tick()
    expect((await host.tick({ crash: true })).action).toMatchObject({ taskKey: 'a' })
    host.restart()
    await host.recover()
    await ownerIsAskedAboutConflict(host)
    expect(host.dispatchesOf('a')).toHaveLength(1)
  })

  it("starts over when a resumed task's result conflicts with the owner's own commit", async () => {
    const host = await resumableHost()
    await host.run()
    await commitOwnEdit(host)
    await host.finish('a', { filesModified: ['src/a.ts'] })
    expect((await host.tick()).action?.kind).toBe('ingest-report')
    expect(await host.tick()).toMatchObject({
      action: { kind: 'apply-node' },
      outcome: { reason: 'objective-node-apply-conflict' }
    })
    await ownerIsAskedAboutConflict(host)
    await startsOverAndFinishes(host)
  })

  it('still restores edits that were saved after such a conflict was settled', async () => {
    const host = await parallelHost()
    await commitOwnEdit(host)
    await host.finish('a', { files: { 'src/a.ts': 'from a\n' } })
    await host.tick()
    await host.tick()
    await ownerIsAskedAboutConflict(host)
    await host.tick({ answer: { kind: 'retry-node', taskKey: 'a' } })
    await host.finish('a', { files: { 'src/a.ts': 'half of a\n' }, ...REQUEST_B })
    await host.finish('b', B_DONE)
    await host.run()
    // a retry of the resumed worker looks for earlier conflicts, the resume itself does not
    await host.fail('a')
    await host.run()
    const { target, prompt } = host.worker('a')
    expect(prompt).toContain('RESUMED TASK')
    expect(await gitText(target.workspacePath, ['show', 'HEAD:src/a.ts'])).toBe('half of a')
  })

  it('never resumes a task the plan dropped, amended or replaced', async () => {
    const host = await suspendedHost()
    await host.tick({ answer: { kind: 'skip-node', taskKey: 'a', rationale: 'Not needed' } })
    await host.finish('b', B_DONE)
    await host.run()
    expect(host.waits()).toEqual([])
    expect(claimAgain(host)).toBe(false)
    expect(host.dispatchesOf('a')).toHaveLength(1)
    await expect(host.enrolledFile('src/a.ts')).rejects.toThrow()
  })

  it('starts an amended task over without its old edits', async () => {
    const host = await suspendedHost()
    await host.finish('b', B_DONE)
    const digest = 'amended-a'
    await host.tick({
      answer: {
        kind: 'amend-plan',
        revisionId: host.revisionId,
        attestation: 'A changed',
        patch: {
          digest,
          attestation: 'A changed',
          upsertTasks: [{ ...planTask('a'), spec: 'Do something else' }],
          dropTaskKeys: []
        }
      }
    })
    await host.run()
    expect(claimAgain(host)).toBe(false)
    const { target, prompt } = host.worker('a')
    expect(prompt).not.toContain('RESUMED TASK')
    await expect(gitText(target.workspacePath, ['show', 'HEAD:src/a.ts'])).rejects.toThrow()
  })

  it('does not resume past an expired budget, and keeps what was already spent', async () => {
    const host = await suspendedHost()
    await host.finish('b', B_DONE)
    host.setTurnBudget(2)
    await host.run()
    expect(host.dispatchesOf('a')).toHaveLength(1)
    expect(host.waits()).toMatchObject([{ state: 'woken' }])

    host.setTurnBudget(3)
    await host.run()
    expect(host.dispatchesOf('a')).toHaveLength(2)
    await host.finish('a', { filesModified: ['src/a.ts'], ...REQUEST_B })
    await host.run()
    expect(host.dispatchesOf('a')).toHaveLength(2)
  })
})
