import { rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Intervention } from '../../shared/fork-heimdall/owner/intervention'
import type { WatcherEnrollment } from '../../shared/fork-heimdall/watcher-types'
import type { ObjectivePlanTask } from '../../shared/fork-heimdall-objective/plan-schema'
import type { RequirementMapping } from '../../shared/fork-heimdall-objective/requirement-contract'
import { enrollment } from './action-executor-test-fixtures'
import { createDependencyWaitHost } from './dependency-wait-test-host'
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

async function startedHost(
  workspace: 'folder' | 'git',
  capabilities: WatcherEnrollment['capabilities'] = {}
): Promise<Host> {
  const host = await createDependencyWaitHost({
    workspace,
    plan: [planTask('a'), planTask('b')],
    temporaryDirectories,
    capabilities: { ...enrollment.capabilities, ...capabilities }
  })
  hosts.push(host)
  await host.run()
  return host
}

function amendment(host: Host, digest: string, upsertTasks: ObjectivePlanTask[]): Intervention {
  return {
    kind: 'amend-plan',
    revisionId: host.revisionId,
    attestation: 'The plan was wrong',
    patch: { digest, attestation: 'The plan was wrong', upsertTasks, dropTaskKeys: [] }
  }
}

async function amend(host: Host, answer: Intervention): Promise<void> {
  expect((await host.tick({ answer })).outcome).toMatchObject({ effect: 'landed' })
}

function nodeStates(host: Host): string[] {
  return host.objectiveStore.project('watcher-1', host.ledger()).nodes.map(({ state }) => state)
}

const SECOND_A = { ...planTask('a'), spec: 'Do it another way' }

describe('tasks an owner amends', () => {
  it.each(['folder', 'git'] as const)(
    'runs an amended task again after it succeeded, once, and nothing else (%s)',
    async (workspace) => {
      const host = await startedHost(workspace)
      await host.finish('a', { files: { 'src/a.ts': 'first\n' } })
      await host.run()
      await host.finish('b', { files: { 'src/b.ts': 'b\n' } })
      while (nodeStates(host).some((state) => state !== 'succeeded')) {
        await host.tick()
      }

      await amend(host, amendment(host, 'second-a', [SECOND_A, planTask('b')]))
      host.restart()
      await host.run()
      await host.run()

      expect(host.dispatchesOf('a')).toHaveLength(2)
      expect(host.dispatchesOf('b')).toHaveLength(1)
      expect(host.worker('a').prompt).toContain('Do it another way')
      await host.finish('a', { files: { 'src/a.ts': 'second\n' } })
      await host.run()
      expect(nodeStates(host)).toEqual(['succeeded', 'succeeded'])
      expect(host.dispatchesOf('a')).toHaveLength(2)
    }
  )

  it('stops the worker on the old text before it starts another', async () => {
    const host = await startedHost('git')
    await amend(host, amendment(host, 'second-a', [SECOND_A]))
    await host.run()
    expect(host.dispatchesOf('a')).toHaveLength(1)
    await host.fail('a')
    await host.run()
    expect(host.dispatchesOf('a')).toHaveLength(2)
    expect(host.worker('a').prompt).toContain('Do it another way')
  })

  it("starts over from a report on the old text, whose edits are still the task's own", async () => {
    const host = await startedHost('folder')
    await host.finish('a', { files: { 'src/a.ts': 'first\n' } })
    await amend(host, amendment(host, 'second-a', [SECOND_A]))
    await host.run()
    expect(host.dispatchesOf('a')).toHaveLength(2)
    expect(host.worker('a').prompt).toContain('Do it another way')
    expect(await host.finish('a', { filesModified: ['src/a.ts'] })).toBeNull()
    await host.run()
    expect(nodeStates(host)).toEqual(['succeeded', 'dispatched'])
  })

  it('runs a failed task again once a planner repaired it under its own key', async () => {
    const host = await startedHost('folder', { review: 'off' })
    await host.finish('a', { files: { 'src/a.ts': 'first\n' } })
    await writeFile(join(host.root, 'outside.txt'), 'not mine\n')
    expect((await host.tick()).outcome).toMatchObject({ effect: 'not-landed' })
    await rm(join(host.root, 'outside.txt'))
    host.objectiveStore.ingestPlanPatch({
      watcherId: 'watcher-1',
      revisionId: host.revisionId,
      dispatchId: 'repair-planner-1',
      repairOrdinal: 1,
      report: { repair: { upsertTasks: [SECOND_A], dropTaskKeys: [] }, assumptions: [] },
      createdAtMs: 1
    })
    await host.run()
    expect(host.dispatchesOf('a')).toHaveLength(2)
    expect(await host.finish('a', { filesModified: ['src/a.ts'] })).toBeNull()
    await host.run()
    expect(nodeStates(host)).toEqual(['succeeded', 'dispatched'])
  })

  it('refuses a patch that brings back a digest the plan already had', async () => {
    const host = await startedHost('git')
    const [{ digest }] = host.objectiveStore.project('watcher-1').revisions
    const refused = await host.tick({ answer: amendment(host, digest, [SECOND_A]) })
    expect(refused.outcome).toEqual({
      effect: 'not-landed',
      reason: expect.stringMatching(/digest-in-use.*new patch\.digest/u)
    })
    await amend(host, amendment(host, 'second-a', [SECOND_A]))

    const amendAgain = (
      upsertTasks: ObjectivePlanTask[],
      requirementMappings?: RequirementMapping[]
    ) =>
      host.objectiveStore.amendRevision({
        watcherId: 'watcher-1',
        revisionId: host.revisionId,
        amendedAtMs: 1,
        activatedDigest: digest,
        requirementMappings,
        patch: { digest: 'second-a', attestation: 'Again', upsertTasks, dropTaskKeys: [] }
      })
    expect(amendAgain([SECOND_A])).toMatchObject({ ok: true, replayed: true })
    expect(amendAgain([planTask('a')])).toMatchObject({ ok: false, reason: 'digest-in-use' })
    const mapped = [
      { taskKey: 'a', criterionIndex: null, requirements: [{ id: 'R1', digest: 'c'.repeat(64) }] }
    ]
    expect(amendAgain([SECOND_A], mapped)).toMatchObject({ ok: false, reason: 'digest-in-use' })
  })
})
