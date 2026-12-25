import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { dependencyRequest } from './dependency-wait-test-host'
import {
  LAUNCH_CLIENT_NEW_ID_PER_ATTEMPT,
  LAUNCH_CLIENT_ONE_ID,
  launchContract,
  launchWorkers,
  probeLaunches
} from './launch-scenario-test-fixtures'
import { cleanupTemporaryDirectories } from './objective-temp-workspace-test-fixtures'
import {
  createRequirementTrackingHost,
  requirementResults,
  type WorkerAnswer
} from './requirement-tracking-test-host'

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
  it.each(['folder', 'git', 'git-worktrees'] as const)(
    'verifies, repairs and lands once through suspensions and restarts (%s)',
    async (workspace) => {
      let reviews = 0
      const host = await createRequirementTrackingHost({
        workspace,
        contract: {
          ...launchContract('enforced'),
          lanesEnabled: false,
          maxConcurrency: workspace === 'git-worktrees' ? 2 : 1,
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
            workspacePath: () => host.workerTarget.workspacePath,
            client: LAUNCH_CLIENT_NEW_ID_PER_ATTEMPT,
            // the first review leaves R3 open, so it takes an extra pass
            review: async (path, prompt) => {
              const judge = await probeLaunches(path)
              reviews += 1
              const open = reviews === 1 ? { verdict: 'unverified' as const } : {}
              return requirementResults(prompt, (id) => ({
                ...judge(id),
                ...(id === 'R3' ? open : {})
              }))
            },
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
      let result = await host.tick()
      for (let step = 0; step < 60; step += 1) {
        if (result.held === 'awaiting-approval') {
          approved.push(result.action?.kind ?? '')
          host.approve(result.action)
        } else if (result.held !== undefined || result.outcome?.effect === 'not-landed') {
          break
        }
        // the host stops between every two steps
        host.restart()
        result = await host.tick()
      }
      expect(approved).toEqual(['approve-requirements', 'approve-ownership', 'approve-ownership'])
      expect(reviews).toBe(3)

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
