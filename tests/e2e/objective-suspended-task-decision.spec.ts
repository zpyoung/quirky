import { test, expect } from './helpers/quirky-app'
import { waitForActiveWorktree, waitForSessionReady } from './helpers/store'
import { objectiveResultDigest } from '../../src/main/fork-heimdall-objective/execution-context'
import { ObjectiveDatabase } from '../../src/main/fork-heimdall-objective/objective-database'
import { ObjectiveStore } from '../../src/main/fork-heimdall-objective/objective-store'
import { getQuirkyProfileDirectory } from '../../src/main/quirky-profiles/profile-storage-paths'
import { OBJECTIVE_SUSPENDED_WORKER_STOP_MS } from '../../src/shared/fork-heimdall-objective/dependency-wait-types'
import type { ObjectivePlanTask } from '../../src/shared/fork-heimdall-objective/plan-schema'

const task = (taskKey: string, title: string): ObjectivePlanTask => ({
  taskKey,
  title,
  spec: title,
  deps: [],
  criteria: [{ body: `${title} works`, shellCheckable: false, checkCommand: null }],
  declaresDependencyChange: false,
  territory: ['src/**']
})
const PAGE = task('report-page', 'Show the report')
const PARSER = task('report-parser', 'Parse the report')

test('a task suspended in a shared workspace asks before it continues without its provider', async ({
  quirkyPage: page,
  electronApp
}, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 1000 })
  await waitForSessionReady(page)
  const worktreeId = await waitForActiveWorktree(page)
  const userData = await electronApp.evaluate(({ app }) => app.getPath('userData'))
  const profileId = await page.evaluate(
    async () => (await window.api.quirkyProfiles.list()).activeProfileId
  )
  const database = new ObjectiveDatabase(getQuirkyProfileDirectory(profileId, userData))
  try {
    const watcherId = await page.evaluate(async (worktreeId) => {
      const store = window.__store!
      const worktree = Object.values(store.getState().worktreesByRepo)
        .flat()
        .find((entry) => entry.id === worktreeId)
      if (!worktree) {
        throw new Error('Expected the seeded worktree')
      }
      const { entry } = await window.api.heimdall.enroll({
        kind: 'objective',
        repoId: worktree.repoId,
        worktreeId,
        capabilities: {
          plan: 'gated',
          implement: 'gated',
          review: 'gated',
          check: 'gated',
          land: 'gated'
        },
        budget: { wallClockActiveMs: 3_600_000, turns: 4 },
        kindPayload: {
          objectiveText: 'Show the parsed report.',
          tier: 'standard',
          landingBar: 'files-on-disk',
          maxConcurrency: 1,
          workspaceKind: 'git',
          writeTerritory: ['src/**'],
          roleAgents: {},
          sitterOverrides: {},
          runtimeDependencies: { version: 1 }
        }
      })
      store.getState().openHeimdallPage()
      store.getState().selectHeimdallWatcher({
        watcherId: entry.enrollment.watcherId,
        connectionId: null,
        pairingRevision: null
      })
      return entry.enrollment.watcherId
    }, worktreeId)
    const escalations = page.getByRole('region', { name: 'Open escalations' })
    await expect(escalations).toContainText('Start the planner', { timeout: 30_000 })

    // No agent runs here, so the plan and the worker's request are stored while the watcher is paused.
    await page.getByRole('button', { name: 'Pause', exact: true }).click()
    const resume = page.getByRole('button', { name: 'Resume', exact: true })
    await expect(resume).toBeVisible()
    const objectives = new ObjectiveStore(database)
    const { revisionId, digest } = objectives.ingestPlan({
      watcherId,
      revisionNumber: 1,
      dispatchId: 'seeded-planner',
      report: { plan: [PAGE, PARSER], assumptions: [] },
      digest: 'seeded-plan',
      createdAtMs: Date.now()
    })
    objectives.activatePlan({ watcherId, revisionId, digest, approvedAtMs: Date.now() })
    const wait = objectives.dependencyWaits.park({
      watcherId,
      revisionId,
      taskKey: PAGE.taskKey,
      dispatchId: 'seeded-worker',
      payload: {
        rootEvidenceKey: `${revisionId}:${PAGE.taskKey}`,
        planTaskDigest: objectiveResultDigest(PAGE),
        baseCommit: null,
        parkedCommit: null,
        attemptFingerprint: 'seeded-attempt',
        request: {
          version: 1,
          provider: PARSER.taskKey,
          requires: { paths: ['src/report-parser.ts'] },
          reason: 'The page needs the parsed rows.',
          checkpoint: 'The empty page is done.'
        },
        report: {
          taskKey: PAGE.taskKey,
          summary: 'Built the empty page.',
          filesModified: [],
          criteriaSelfAssessment: []
        },
        reportDigest: 'seeded-report'
      },
      createdAtMs: Date.now() - OBJECTIVE_SUSPENDED_WORKER_STOP_MS
    })
    expect(wait?.state).toBe('waiting')
    await resume.click()

    await expect(escalations).toContainText('Start a new worker on the saved edits', {
      timeout: 30_000
    })
    await expect(escalations).toContainText('it cannot run while these edits sit in the shared')
    await expect(escalations).toContainText('src/report-parser.ts')
    await expect(escalations).toContainText('The page needs the parsed rows.')
    await escalations.scrollIntoViewIfNeeded()
    await page.screenshot({
      path: testInfo.outputPath('appearance-screenshots/objective-suspended-task-decision.png')
    })

    await escalations.getByRole('button', { name: 'Approve: Continue suspended task' }).click()
    await expect(escalations).not.toContainText('Start a new worker on the saved edits', {
      timeout: 30_000
    })

    // nothing proves that the seeded worker ended, so that needs its own answer
    await expect(escalations).toContainText('Approving confirms that it has ended', {
      timeout: 30_000
    })
    await expect(escalations).toContainText('Its earlier worker may still be running')
    await escalations.scrollIntoViewIfNeeded()
    await page.screenshot({
      path: testInfo.outputPath('appearance-screenshots/objective-suspended-worker-ended.png')
    })
    await escalations.getByRole('button', { name: 'Approve: Continue suspended task' }).click()
    await expect(escalations).not.toContainText('Approving confirms that it has ended', {
      timeout: 30_000
    })
  } finally {
    database.close()
  }
})
