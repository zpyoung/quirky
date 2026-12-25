import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { dependencyRequest } from './dependency-wait-test-host'
import {
  LAUNCH_CLIENT_NEW_ID_PER_ATTEMPT,
  LAUNCH_CLIENT_ONE_ID,
  launchContract,
  launchWorkers
} from './launch-scenario-test-fixtures'
import { cleanupTemporaryDirectories } from './objective-temp-workspace-test-fixtures'
import { createRequirementTrackingHost, type WorkerAnswer } from './requirement-tracking-test-host'

vi.mock('electron', () => ({}))

const temporaryDirectories: string[] = []
const hosts: { close(): void }[] = []

afterEach(async () => {
  hosts.splice(0).forEach((host) => host.close())
  await cleanupTemporaryDirectories(temporaryDirectories)
})

/** Every task but the server stops once, half done, to wait for the server. */
function interruptedWorkers(workers: WorkerAnswer): WorkerAnswer {
  const asked = new Set<string>()
  return async (action, prompt) => {
    const report = await workers(action, prompt)
    if (
      action.kind !== 'dispatch-node' ||
      action.taskKey === 'server' ||
      asked.has(action.taskKey) ||
      typeof report !== 'object'
    ) {
      return report
    }
    asked.add(action.taskKey)
    return {
      ...report,
      criteriaSelfAssessment: [{ criterionIndex: 0, result: 'unknown', note: 'Half done.' }],
      dependencyRequest: dependencyRequest('server', ['src/server.mjs'])
    }
  }
}

describe('suspended tasks in a run with requirement and ownership tracking', () => {
  it.each(['folder', 'git'] as const)(
    'verifies, repairs and lands once after its tasks were suspended (%s)',
    async (workspace) => {
      const host = await createRequirementTrackingHost({
        workspace,
        contract: {
          ...launchContract('enforced'),
          lanesEnabled: false,
          runtimeDependencies: { version: 1 }
        },
        temporaryDirectories,
        prepare: async (_target, storage) => {
          await mkdir(join(storage, 'fork-heimdall-objective'), { recursive: true })
          await writeFile(
            join(storage, 'fork-heimdall-objective', 'ownership-review.json'),
            JSON.stringify({ mode: 'enforce' })
          )
        },
        ownershipProvider: async () => null,
        answer: interruptedWorkers(
          launchWorkers({
            workspacePath: () => host.target.workspacePath,
            client: LAUNCH_CLIENT_NEW_ID_PER_ATTEMPT,
            corrections: [
              {
                taskKey: 'one-request-id',
                client: LAUNCH_CLIENT_ONE_ID,
                requirementIds: ['R2']
              }
            ]
          })
        )
      })
      hosts.push(host)

      const approved: string[] = []
      let result = await host.run()
      while (result.held === 'awaiting-approval' && approved.length < 5) {
        approved.push(result.action?.kind ?? '')
        host.approve(result.action)
        result = await host.run()
      }

      expect(approved).not.toContain('resume-suspended-task')
      expect(
        host.dispatched.flatMap(({ action }) =>
          action.kind === 'dispatch-node' ? [action.taskKey] : []
        )
      ).toEqual(['server', 'client', 'client', 'one-request-id', 'one-request-id'])
      expect(host.submissions.map(({ status }) => status)).not.toContain('rejected')
      expect(
        host.detail().requirements?.verification?.requirements.map(({ verdict }) => verdict)
      ).toEqual(['met', 'met', 'met'])
      expect(host.detail().landing).toHaveLength(1)
    }
  )
})
