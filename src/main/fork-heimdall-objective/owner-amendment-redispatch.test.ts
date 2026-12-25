import { rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Intervention } from '../../shared/fork-heimdall/owner/intervention'
import type { PlannerRepairReport } from '../../shared/fork-heimdall-objective/plan-repair-schema'
import type { ObjectivePlanTask } from '../../shared/fork-heimdall-objective/plan-schema'
import type { RequirementMapping } from '../../shared/fork-heimdall-objective/requirement-contract'
import { workerReleaseConfirmed } from '../fork-heimdall/runner-worker-release'
import { createDependencyWaitHost } from './dependency-wait-test-host'
import { cleanupTemporaryDirectories } from './objective-temp-workspace-test-fixtures'
import { createRequirementTrackingHost, planTask } from './requirement-tracking-test-host'

vi.mock('electron', () => ({}))

type Host = Awaited<ReturnType<typeof createDependencyWaitHost>>
const temporaryDirectories: string[] = []
const hosts: { close(): void }[] = []

afterEach(async () => {
  for (const host of hosts.splice(0)) {
    host.close()
  }
  await cleanupTemporaryDirectories(temporaryDirectories)
})

async function startedHost(
  workspace: 'folder' | 'git',
  options: Partial<Parameters<typeof createDependencyWaitHost>[0]> = {}
): Promise<Host> {
  const host = await createDependencyWaitHost({
    workspace,
    plan: [planTask('a'), planTask('b')],
    temporaryDirectories,
    ...options
  })
  hosts.push(host)
  await host.run()
  return host
}

function amendment(
  revisionId: string,
  digest: string,
  upsertTasks: ObjectivePlanTask[]
): Intervention {
  return {
    kind: 'amend-plan',
    revisionId,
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

      await amend(host, amendment(host.revisionId, 'second-a', [SECOND_A, planTask('b')]))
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
    await amend(host, amendment(host.revisionId, 'second-a', [SECOND_A]))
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
    await amend(host, amendment(host.revisionId, 'second-a', [SECOND_A]))
    await host.run()
    expect(host.dispatchesOf('a')).toHaveLength(2)
    expect(host.worker('a').prompt).toContain('Do it another way')
    expect(await host.finish('a', { filesModified: ['src/a.ts'] })).toBeNull()
    await host.run()
    expect(nodeStates(host)).toEqual(['succeeded', 'dispatched'])
  })

  it('runs a failed task again once a planner repaired it under its own key', async () => {
    const host = await startedHost('folder', { capabilities: { review: 'off' } })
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

  it('lets go of the session that ran the old text once its lane continues from another', async () => {
    const host = await startedHost('folder', {
      plan: [planTask('a'), planTask('b', { deps: ['a'] })],
      contract: { lanesEnabled: true }
    })
    await host.finish('a', { files: { 'src/a.ts': 'first\n' } })
    await host.tick()
    await amend(host, amendment(host.revisionId, 'second-a', [SECOND_A]))
    await host.run()
    const [first, second] = host.dispatchesOf('a').map(({ dispatchId }) => dispatchId)
    await host.finish('a', { files: { 'src/a.ts': 'second\n' } })
    await host.tick()

    expect(workerReleaseConfirmed(host.ledger(), first)).toBe(true)
    expect(workerReleaseConfirmed(host.ledger(), second)).toBe(false)
  })

  it('refuses a patch that brings back a digest the plan already had', async () => {
    const host = await startedHost('git')
    const [{ digest }] = host.objectiveStore.project('watcher-1').revisions
    const refused = await host.tick({ answer: amendment(host.revisionId, digest, [SECOND_A]) })
    expect(refused.outcome).toEqual({
      effect: 'not-landed',
      reason: expect.stringMatching(/digest-in-use.*new patch\.digest/u)
    })
    await amend(host, amendment(host.revisionId, 'second-a', [SECOND_A]))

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

describe('a task that failed', () => {
  /** Task `a` of the plan fails `failures` times. `repairs` is what each planner answers. */
  async function failingHost(
    failures: number,
    repairs: PlannerRepairReport[],
    {
      plan = [planTask('a')],
      unreadable = 0,
      owner
    }: {
      plan?: ObjectivePlanTask[]
      unreadable?: number
      owner?: { agent: 'claude' }
    } = {}
  ) {
    let outside = ''
    let runs = 0
    let lost = 0
    const answers = [...repairs]
    const host = await createRequirementTrackingHost({
      workspace: 'folder',
      temporaryDirectories,
      contract: { lanesEnabled: false },
      capabilities: { review: 'off' },
      owner,
      prepare: async ({ workspacePath }) => {
        outside = join(workspacePath, 'outside.txt')
      },
      // a change outside the territory makes the host refuse the report
      beforeExecute: async (action) => {
        if (action.kind === 'ingest-plan' && action.plannerMode === 'repair' && lost < unreadable) {
          lost += 1
          await rm(action.reportPath)
        }
        await (action.kind === 'ingest-report' && runs <= failures
          ? writeFile(outside, '')
          : rm(outside, { force: true }))
      },
      answer: (action) => {
        if (action.kind === 'dispatch-node') {
          runs += 1
          return {
            taskKey: 'a',
            summary: 'Done',
            filesModified: [],
            criteriaSelfAssessment: [{ criterionIndex: 0, result: 'pass', note: 'Checked' }]
          }
        }
        return action.kind === 'dispatch-planner' && action.plannerMode === 'repair'
          ? answers.shift()
          : { plan, assumptions: [] }
      }
    })
    hosts.push(host)
    return host
  }

  type FailingHost = Awaited<ReturnType<typeof failingHost>>

  function repair(claim: string, upsertTasks: ObjectivePlanTask[]): PlannerRepairReport {
    return {
      repair: { upsertTasks, dropTaskKeys: [] },
      assumptions: [{ claim, dependentTaskKeys: [] }]
    }
  }

  function promptsOf(host: FailingHost, kind: 'dispatch-node' | 'dispatch-planner'): string[] {
    return host.dispatched.filter(({ action }) => action.kind === kind).map(({ prompt }) => prompt)
  }

  async function runUntilRepairIs(host: FailingHost, status: string, count: number) {
    const patches = () => host.objectiveStore.listPlanPatches(host.watcherId)
    while (patches().filter((patch) => patch.status === status).length < count) {
      expect((await host.tick()).held).toBeUndefined()
    }
  }

  async function amendFailedTask(host: FailingHost) {
    const [{ id }] = host.objectiveStore.project(host.watcherId).revisions
    const landed = await host.tick(amendment(id, 'second-a', [SECOND_A]))
    expect(landed.outcome).toMatchObject({ effect: 'landed' })
  }

  it.each([1, 2])("runs the owner's text after %i refused repairs", async (refused) => {
    const host = await failingHost(1, [repair('First', []), repair('Second', [])])
    await runUntilRepairIs(host, 'rejected', refused)
    await amendFailedTask(host)
    await host.run()

    expect(promptsOf(host, 'dispatch-planner')).toHaveLength(1 + refused)
    expect(promptsOf(host, 'dispatch-node')).toEqual([
      expect.stringContaining('Implement a'),
      expect.stringContaining('Do it another way')
    ])
    expect(host.objectiveStore.project(host.watcherId).nodes[0].dispatchId).not.toBeNull()
  })

  it.each([
    ['is waiting to be applied', true],
    ['was not read yet', false]
  ])("keeps the owner's text over a repair of the old text that %s", async (_, stored) => {
    const rewrite = repair('Rewritten', [{ ...planTask('a'), spec: 'Do as the planner says' }])
    const host = await failingHost(1, [rewrite])
    if (stored) {
      await runUntilRepairIs(host, 'pending', 1)
    } else {
      while (promptsOf(host, 'dispatch-planner').length < 2) {
        await host.tick()
      }
    }
    await amendFailedTask(host)
    await host.run()

    expect(promptsOf(host, 'dispatch-node')).toEqual([
      expect.stringContaining('Implement a'),
      expect.stringContaining('Do it another way')
    ])
    expect(host.objectiveStore.listPlanPatches(host.watcherId)).toMatchObject([
      { status: 'rejected', rejection: expect.stringContaining('changes-amended-task') }
    ])
  })

  it('applies the repair an owner asked for before it asks the owner again', async () => {
    const rewrite = repair('Rewritten', [{ ...planTask('a'), spec: 'Do as the planner says' }])
    const host = await failingHost(1, [rewrite], { owner: { agent: 'claude' } })
    while ((await host.tick()).held !== 'deviation') {
      expect(promptsOf(host, 'dispatch-node').length).toBeLessThan(2)
    }
    await host.tick({ kind: 'dispatch-planner', guidance: 'Plan it another way' })
    await host.run()

    expect(promptsOf(host, 'dispatch-planner')).toHaveLength(2)
    expect(promptsOf(host, 'dispatch-node')).toEqual([
      expect.stringContaining('Implement a'),
      expect.stringContaining('Do as the planner says')
    ])
  })

  it('starts the repair budget again after an amendment, also for reports nobody could read', async () => {
    const back = repair('It was fine', [planTask('a')])
    const host = await failingHost(2, [back, back, back], { unreadable: 2 })
    while (promptsOf(host, 'dispatch-planner').length < 3) {
      await host.tick()
    }
    expect((await host.tick()).outcome).toMatchObject({ effect: 'not-landed' })
    await amendFailedTask(host)
    await runUntilRepairIs(host, 'applied', 1)
    await host.run()

    expect(promptsOf(host, 'dispatch-node')).toHaveLength(3)
  })

  it('asks for approval once two repairs changed other tasks and started nothing', async () => {
    const b = planTask('b', { deps: ['a'] })
    const around = ['First', 'Second', 'Third'].map((claim) =>
      repair(claim, [planTask('a'), { ...b, spec: claim }])
    )
    const host = await failingHost(1, around, { plan: [planTask('a'), b] })
    expect((await host.run()).outcome).toMatchObject({ effect: 'not-landed' })
    expect(await host.run()).toMatchObject({
      held: 'awaiting-approval',
      action: { kind: 'dispatch-planner', repairOrdinal: 3 }
    })
  })

  it('asks for approval once two repairs left the plan as it was', async () => {
    const unchanged = ['First', 'Second', 'Third'].map((claim) => repair(claim, [planTask('a')]))
    const host = await failingHost(1, unchanged)
    await host.run()
    expect(await host.run()).toMatchObject({
      held: 'awaiting-approval',
      action: { kind: 'dispatch-planner', repairOrdinal: 3 }
    })
    expect(promptsOf(host, 'dispatch-planner').at(-1)).toContain('changes-nothing')
  })

  it('runs again when a repair that was refused before now changes it', async () => {
    const back = repair('It was fine', [planTask('a')])
    const host = await failingHost(2, [back, back])
    await runUntilRepairIs(host, 'rejected', 1)
    await amendFailedTask(host)
    await runUntilRepairIs(host, 'applied', 1)
    await host.run()

    expect(promptsOf(host, 'dispatch-node')).toHaveLength(3)
    expect(promptsOf(host, 'dispatch-node')[2]).toContain('Implement a')
  })
})
