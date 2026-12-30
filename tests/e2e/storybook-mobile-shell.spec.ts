import { mkdir } from 'node:fs/promises'
import { expect } from '@stablyai/playwright-test'
import { z } from 'zod'
import { openShellScene, shellScenes } from './helpers/storybook-shell-scenes'
import { test } from './helpers/storybook-server'

// The outer page hosts Storybook; ShellScene supplies the actual phone viewport.
test.use({ channel: 'chrome', headless: true, viewport: { width: 1280, height: 1000 } })
test.describe.configure({ timeout: 360_000 })

const storyIndex = z.object({
  entries: z.record(z.string(), z.object({ id: z.string(), title: z.string(), type: z.string() }))
})

// Bound each preview server, page and trace to one family of full-document navigations.
for (const group of new Set(shellScenes.map((scene) => scene.group))) {
  test(`renders mobile ${group} states and resets locally changed scenes`, async ({
    page,
    request,
    storybookOrigin
  }, testInfo) => {
    const index = await request.get(`${storybookOrigin}/index.json`, { timeout: 5_000 })
    await expect(index).toBeOK()
    const { entries } = storyIndex.parse(await index.json())
    await mkdir(testInfo.outputPath('appearance-screenshots'), { recursive: true })
    const failures: { id: string; error: unknown }[] = []

    for (const scene of shellScenes) {
      if (scene.group !== group) {
        continue
      }
      try {
        await test.step(scene.id, async () => {
          expect(entries[scene.id]).toEqual({ id: scene.id, title: scene.title, type: 'story' })
          const { iframe, mobile } = await openShellScene(page, storybookOrigin, scene)
          await expect(scene.visible(mobile)).toBeVisible({ timeout: 15_000 })
          await scene.check?.(mobile)

          if (scene.capture) {
            const path = testInfo.outputPath('appearance-screenshots', `${scene.id}.png`)
            await iframe.screenshot({ path, animations: 'disabled', timeout: 5_000 })
            await testInfo.attach(scene.id, { path, contentType: 'image/png' })
          }
          if (scene.exercise) {
            const changed = await scene.exercise(mobile)
            await expect(changed).toBeVisible()
            await page.reload({ waitUntil: 'domcontentloaded', timeout: 15_000 })
            await expect(scene.visible(mobile)).toBeVisible({ timeout: 15_000 })
            await scene.check?.(mobile)
            await expect(changed).toBeHidden()
          }
        })
      } catch (error) {
        failures.push({ id: scene.id, error })
        // The next scene gets a fresh document. Keep this one's failure evidence before leaving.
        if (new URL(page.url()).searchParams.get('id') === scene.id) {
          try {
            const body = await page.screenshot({ animations: 'disabled', timeout: 5_000 })
            await testInfo.attach(`${scene.id}-failure`, { body, contentType: 'image/png' })
          } catch (evidenceError) {
            failures.push({ id: `${scene.id} (failure evidence)`, error: evidenceError })
          }
        }
      }
    }

    if (failures.length > 0) {
      throw new AggregateError(
        failures.map(({ error }) => error),
        `Mobile shell stories failed: ${failures.map(({ id }) => id).join(', ')}`
      )
    }
  })
}
