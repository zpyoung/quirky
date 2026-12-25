import type { TestInfo } from '@stablyai/playwright-test'
import { existsSync } from 'node:fs'
import { mkdir, rename, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { z } from 'zod'
import {
  approve,
  capturePanel,
  openResources,
  press,
  project,
  resourcesSession,
  runResources,
  savedIn,
  seedProfile,
  showScope,
  withRepository
} from './helpers/project-resources-profile'
import { expect, test } from './helpers/quirky-app'
import { waitForActiveWorktree, waitForSessionReady } from './helpers/store'

const present = ['project-resources', 'issues'].every((name) =>
  existsSync(resolve('plugins', name, 'quirky-plugin.json'))
)
test.skip(!present, 'Requires both first-party plugin packages')

const savedSchema = z.object({ value: z.object({ entry: z.object({ id: z.string() }) }) })
const createdSchema = z.object({
  value: z.object({ collection: z.object({ id: z.string(), revision: z.number() }) })
})

/** Renames a saved file, puts another one in its place, then removes it. */
async function followAndReview(testInfo: TestInfo, base: string, repository: string) {
  const session = resourcesSession(testInfo)
  let running: Awaited<ReturnType<typeof session.launch>> | undefined
  const at = (path: string) => join(repository, path)
  await writeFile(at('src/plan.ts'), 'export const plan = 1\n')
  await mkdir(at('docs'), { recursive: true })
  try {
    await seedProfile(session.userDataDir, base, repository)
    running = await session.launch()
    const { page } = running
    await waitForSessionReady(page)
    const worktree = await waitForActiveWorktree(page)
    await approve(page)

    let operations = 0
    const run = (command: string, input: object) =>
      runResources(page, command, {
        projectKey: project,
        operationId: `health-${(operations += 1)}`,
        ...input
      })
    await run('resources.save', { target: { kind: 'url', url: 'https://example.com/plan' } })
    const { entry } = savedSchema.parse(
      await run('resources.save', {
        target: {
          kind: 'workspace-path',
          workspaceKey: `worktree:${worktree}`,
          path: 'src/plan.ts',
          item: 'file'
        }
      })
    ).value
    const { collection } = createdSchema.parse(
      await run('collections.create', { name: 'Costs' })
    ).value
    expect(
      await run('collections.add', {
        id: collection.id,
        expectedRevision: collection.revision,
        members: [{ resourceId: entry.id, purpose: 'July baseline' }]
      })
    ).toMatchObject({ ok: true })
    const pointsTo = async () =>
      (await savedIn(page, project)).find(({ id }) => id === entry.id)?.source.name

    const frame = await openResources(page)
    await showScope(frame, project)
    const row = frame.locator(`[data-resource="${entry.id}"]`)
    await expect(row).toContainText('Same as when it was saved.')

    await rename(at('src/plan.ts'), at('docs/plan.ts'))
    await press(frame, 'Refresh')
    await expect(row).toContainText('It was renamed, so this points to its new place.')
    expect(await pointsTo()).toBe('docs/plan.ts')
    await press(frame, 'What docs/plan.ts pointed to before')
    await expect(row.locator('[data-binding="1"]')).toContainText('src/plan.ts')
    await capturePanel(page, frame, 'project-resources-followed')

    await rename(at('docs/plan.ts'), at('docs/plan-v2.ts'))
    await writeFile(at('docs/plan.ts'), 'export const other = 2\n')
    await press(frame, 'Refresh')
    await expect(row).toContainText('Something else is there now.')
    await expect(row.locator('[data-affected]')).toHaveText('Used in Costs')
    expect(await pointsTo()).toBe('docs/plan.ts')
    await press(frame, 'Use its new place: docs/plan.ts')
    await expect(row.locator('.question')).toContainText('docs/plan-v2.ts')
    await expect(row.locator('.question')).toContainText('This changes it for: Costs.')
    await capturePanel(page, frame, 'project-resources-relink')
    await press(frame, 'Update')
    await expect(frame.locator('#feedback')).toHaveText('Updated.')
    await expect(row).toContainText('Same as when it was saved.')
    expect(await pointsTo()).toBe('docs/plan-v2.ts')

    await rm(at('docs/plan-v2.ts'))
    await press(frame, 'Check all')
    await expect(frame.locator('#check-status')).toHaveText(
      "Checked 1 of 2. Needs attention: 1. Can't be checked: 1."
    )
    await press(frame, 'Needs attention (1)')
    await expect(frame.locator('#resources > li')).toHaveCount(1)
    await expect(row).toContainText("This isn't there any more.")
    await capturePanel(page, frame, 'project-resources-attention')
  } finally {
    await session.dispose(running?.app)
  }
}

test('follows a renamed file and lets the user decide about one that was replaced', async () => {
  test.setTimeout(300_000)
  await withRepository((base, repository) => followAndReview(test.info(), base, repository))
})
