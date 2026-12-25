import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createDependencyWaitHost, dependencyRequest } from './dependency-wait-test-host'
import { deriveObjectiveFailureContext } from './dispatch-failure-context'
import { folderTarget } from './objective-workspace-target-test-fixtures'
import { cleanupTemporaryDirectories } from './objective-temp-workspace-test-fixtures'
import { planTask } from './requirement-tracking-test-host'

vi.mock('electron', () => ({}))

const temporaryDirectories: string[] = []
const hosts: { close(): void }[] = []

afterEach(async () => {
  hosts.splice(0).forEach((host) => host.close())
  await cleanupTemporaryDirectories(temporaryDirectories)
})

/** A has handed in a report that asks for B; the kernel has not read it yet. */
async function askingHost(workspace: 'folder' | 'git') {
  const host = await createDependencyWaitHost({
    workspace,
    plan: [planTask('a'), planTask('b')],
    temporaryDirectories
  })
  hosts.push(host)
  await host.run()
  const worker = host.worker('a')
  await host.finish('a', { dependencyRequest: dependencyRequest('b', ['src/b.txt']) })
  return { host, worker }
}

describe('readers of a report that asks for a dependency', () => {
  it.each(['folder', 'git'] as const)(
    'does not let the owner accept it as finished work (%s)',
    async (workspace) => {
      const { host, worker } = await askingHost(workspace)
      await writeFile(join(worker.target.workspacePath, 'src', 'unreported.txt'), 'late\n')
      expect((await host.tick()).outcome).toMatchObject({ effect: 'not-landed' })

      const { outcome } = await host.tick({
        answer: {
          kind: 'accept-report',
          taskKey: 'a',
          dispatchId: worker.dispatchId,
          attestation: 'Looks fine'
        }
      })
      expect(outcome).toMatchObject({ reason: 'accept-report-asks-for-dependency' })
      expect(host.objectiveStore.nodeForDispatch('watcher-1', worker.dispatchId)).toBeNull()
    }
  )

  it('tells the planner which criteria failed when the worker reports a failure', async () => {
    const { host, worker } = await askingHost('folder')
    const ledger = JSON.parse(
      JSON.stringify(host.ledger()).replace('"outcome":"succeeded"', '"outcome":"failed"')
    )
    const reportPath = /"reportPath":"([^"]+)"/u.exec(JSON.stringify(ledger))?.[1] ?? ''
    const report = await readFile(reportPath, 'utf8')
    await writeFile(reportPath, report.replace('"unknown"', '"fail"'))

    const context = await deriveObjectiveFailureContext({
      action: {
        kind: 'dispatch-planner',
        capability: 'plan',
        visibility: 'local',
        contentIdentity: 'content',
        evidenceKey: 'plan:2',
        revisionNumber: 2,
        reason: 'replan-after-failure'
      },
      binding: {
        enrollment: host.watcher(),
        contract: host.payload,
        target: folderTarget(host.root)
      },
      ledger,
      objectiveStore: host.objectiveStore,
      activeRevisionId: host.revisionId
    })
    expect(context).toMatchObject({
      taskKey: worker.taskKey,
      failingCriteria: ['a works — Checked']
    })
  })
})
