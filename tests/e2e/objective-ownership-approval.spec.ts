import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { test, expect } from './helpers/quirky-app'
import { waitForActiveWorktree, waitForSessionReady } from './helpers/store'
import { ObjectiveDatabase } from '../../src/main/fork-heimdall-objective/objective-database'
import { ObjectiveStore } from '../../src/main/fork-heimdall-objective/objective-store'
import {
  DEFAULT_OWNERSHIP_MAP_PATH,
  ownershipReviewPath
} from '../../src/main/fork-heimdall-objective/ownership-review-mode'
import { getQuirkyProfileDirectory } from '../../src/main/quirky-profiles/profile-storage-paths'
import type { OwnershipMap } from '../../src/packages/plugin-sdk/ownership'
import { OWNERSHIP_REPLAY_CASES } from '../../src/shared/fork-heimdall-objective/ownership-replay-cases'

function git(cwd: string, args: string[]): string {
  return execFileSync(
    'git',
    ['-c', 'user.name=Quirky E2E', '-c', 'user.email=e2e@example.com', ...args],
    { cwd, encoding: 'utf8' }
  ).trim()
}

/** Commits a map whose writers really exist in this repository. */
async function commitOwnershipMap(root: string): Promise<void> {
  const write = async (file: string, content: string): Promise<void> => {
    await mkdir(path.dirname(path.join(root, file)), { recursive: true })
    await writeFile(path.join(root, file), content)
  }
  const map: OwnershipMap = JSON.parse(await readFile(DEFAULT_OWNERSHIP_MAP_PATH, 'utf8'))
  const mechanisms = map.mechanisms
    .filter(({ id }) => id === 'pipelines.launch-receipt')
    .map((mechanism) => ({
      ...mechanism,
      authority: {
        ...mechanism.authority,
        modules: mechanism.authority.modules.map((module) => ({
          ...module,
          digest: createHash('sha256').update(`// ${module.path}\n`).digest('hex')
        }))
      }
    }))
  for (const { path: file } of mechanisms.flatMap(({ authority }) => authority.modules)) {
    await write(file, `// ${file}\n`)
  }
  await write(DEFAULT_OWNERSHIP_MAP_PATH, JSON.stringify({ ...map, mechanisms }))
  git(root, ['add', '--force', 'plugins', path.dirname(DEFAULT_OWNERSHIP_MAP_PATH)])
  git(root, ['-c', 'commit.gpgSign=false', 'commit', '--no-verify', '-qm', 'Add ownership map'])
}

test('an enforced objective asks before it starts two retries of the same launch', async ({
  quirkyPage: page,
  electronApp
}, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 1000 })
  await waitForSessionReady(page)
  const worktreeId = await waitForActiveWorktree(page)
  const root = await page.evaluate(
    (id) =>
      Object.values(window.__store!.getState().worktreesByRepo)
        .flat()
        .find((entry) => entry.id === id)?.path,
    worktreeId
  )
  if (!root) {
    throw new Error('Expected the seeded worktree')
  }
  const userData = await electronApp.evaluate(({ app }) => app.getPath('userData'))
  const profileId = await page.evaluate(
    async () => (await window.api.quirkyProfiles.list()).activeProfileId
  )
  const startingCommit = git(root, ['rev-parse', 'HEAD'])
  const database = new ObjectiveDatabase(getQuirkyProfileDirectory(profileId, userData))
  try {
    await commitOwnershipMap(root)
    const modePath = ownershipReviewPath(database.databasePath())
    await mkdir(path.dirname(modePath), { recursive: true })
    await writeFile(modePath, JSON.stringify({ mode: 'enforce' }))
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
          objectiveText: 'Recover launches that lost their answer.',
          tier: 'standard',
          landingBar: 'files-on-disk',
          maxConcurrency: 1,
          workspaceKind: 'git',
          writeTerritory: ['plugins/**'],
          roleAgents: {},
          sitterOverrides: {}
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

    // No agent runs here, so the plan a planner would report is stored while the watcher is paused.
    await page.getByRole('button', { name: 'Pause', exact: true }).click()
    const resume = page.getByRole('button', { name: 'Resume', exact: true })
    await expect(resume).toBeVisible()
    const objectives = new ObjectiveStore(database)
    const lostLaunch = OWNERSHIP_REPLAY_CASES[0]
    const { revisionId } = objectives.ingestPlan({
      watcherId,
      revisionNumber: 1,
      dispatchId: 'seeded-planner',
      report: {
        plan: lostLaunch.tasks.map(({ taskKey, declaredPaths }) => ({
          taskKey,
          title: `Recover launches from ${taskKey}`,
          spec: 'Retry a launch whose answer was lost.',
          deps: [],
          criteria: [
            { body: 'A lost launch runs once', shellCheckable: false, checkCommand: null }
          ],
          declaresDependencyChange: false,
          territory: ['plugins/**'],
          declaredPaths
        })),
        assumptions: []
      },
      digest: 'seeded-plan',
      createdAtMs: Date.now()
    })
    objectives.ownership.saveDeclaration(
      watcherId,
      { kind: 'revision', id: revisionId },
      { declaration: { version: 1, changes: lostLaunch.changes }, problem: null }
    )
    await resume.click()

    await expect(escalations).toContainText('Accept these findings', { timeout: 30_000 })
    await expect(escalations).toContainText(
      'More than one task implements pipelines.launch-receipt'
    )
    await expect(escalations).toContainText('plugins/pipelines/src/engine/run-store.ts')
    await page.screenshot({
      path: testInfo.outputPath('appearance-screenshots/objective-ownership-findings.png')
    })

    await escalations.getByRole('button', { name: 'Approve: Accept ownership findings' }).click()
    await expect(escalations).toContainText('Make the prepared objective plan active.', {
      timeout: 30_000
    })
    await expect(escalations).not.toContainText('Accept these findings')
  } finally {
    database.close()
    git(root, ['reset', '--hard', startingCommit])
  }
})
