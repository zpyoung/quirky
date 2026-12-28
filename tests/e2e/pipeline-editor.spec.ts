import { z } from 'zod'
import { buildIssuePilot } from './helpers/issue-plugin-build'
import { withPresetApp } from './helpers/preset-workspaces'
import {
  capturePanel,
  press,
  project,
  runFromPalette,
  withRepository
} from './helpers/project-resources-profile'
import { test, expect } from './helpers/quirky-app'
import { waitForActiveWorktree } from './helpers/store'

const pipelines = 'quirky.pipelines'

test('adds and modifies a stage in the visual editor, previews it in YAML, saves, and reloads it', async () => {
  test.setTimeout(300_000)
  const grants = JSON.stringify({ [pipelines]: [project] })
  await withRepository(async (base, repository) => {
    const plugins = [
      { pluginKey: pipelines, root: (await buildIssuePilot(base, 'pipelines')).root }
    ]
    const options = { env: { QUIRKY_PLUGIN_PROJECT_SCOPES: grants }, plugins }
    await withPresetApp(test.info(), { base, repository }, options, async ({ page }) => {
      await waitForActiveWorktree(page)
      const run = (commandId: string, args: object) =>
        page.evaluate((call) => window.api.plugins.invokeCommand(call), {
          pluginKey: pipelines,
          commandId,
          args: { projectKey: project, ...args }
        })
      const readDefinition = async (id: string) =>
        z
          .object({ definition: z.object({ revision: z.number(), rawYaml: z.string() }) })
          .parse(await run('panel.read', { view: 'definition', id })).definition
      const created = await run('panel.action', {
        action: 'definition.create',
        payload: { id: 'editor-journey', name: 'Editor journey', starter: 'blank' }
      })
      expect(created).toMatchObject({ id: 'editor-journey', revision: 1 })
      const seeded = await readDefinition('editor-journey')
      await run('panel.action', {
        action: 'definition.saveYaml',
        payload: {
          id: 'editor-journey',
          rawYaml: seeded.rawYaml.replace('stages:', '# keep this comment\nstages:'),
          expectedRevision: seeded.revision
        }
      })
      await runFromPalette(page, 'Open Pipelines', `plugin-panel:plugin:${pipelines}/pipelines`)
      const frame = page.frameLocator('iframe[title="Pipelines"]')
      await expect(
        frame.getByRole('button', { name: 'Editor journey (r2)', exact: true })
      ).toBeVisible({ timeout: 30_000 })
      await press(frame, 'Editor journey (r2)')
      await expect(frame.getByRole('button', { name: 'Work work node' })).toBeVisible()
      await frame.getByRole('button', { name: 'Zoom in' }).click()
      await expect(frame.locator('.pipeline-zoom-label')).toHaveText('110%')
      await frame.locator('.pipeline-flow').focus()
      await page.keyboard.press('+')
      await expect(frame.locator('.pipeline-zoom-label')).toHaveText('120%')
      await frame.getByRole('button', { name: 'Reset zoom' }).click()
      await expect(frame.locator('.pipeline-zoom-label')).toHaveText('100%')
      await frame.getByRole('button', { name: 'Add stage' }).click()
      await expect(frame.getByLabel('Stage name')).toHaveValue('Stage 2')
      await frame.getByLabel('Stage name').fill('Release notes')
      await frame.getByLabel('Prompt').fill('Write the release notes.')
      await frame.getByRole('button', { name: 'Customize cast' }).click()
      await frame.getByLabel('Cast 1 agent').fill('codex')
      await frame.getByLabel('Cast 1 effort').fill('high')
      await frame.getByRole('button', { name: 'YAML', exact: true }).click()
      const yaml = frame.getByLabel('Pipeline YAML editor')
      await expect(yaml).toBeVisible()
      await expect(yaml).toHaveValue(/# keep this comment/)
      await expect(yaml).toHaveValue(/Release notes/)
      await capturePanel(page, frame, 'pipeline-editor-yaml-preview')
      await frame.getByRole('button', { name: 'Visual', exact: true }).click()
      await expect(frame.getByRole('button', { name: 'Release notes work node' })).toBeVisible()
      await frame.getByRole('button', { name: 'Save', exact: true }).click()
      await expect(
        frame.getByRole('button', { name: 'Editor journey (r3)', exact: true })
      ).toBeVisible({ timeout: 30_000 })
      await capturePanel(page, frame, 'pipeline-editor-canvas')
      const saved = await readDefinition('editor-journey')
      expect(saved.rawYaml).toContain('# keep this comment')
      expect(saved.rawYaml).toContain('Release notes')
      await page.reload()
      await runFromPalette(page, 'Open Pipelines', `plugin-panel:plugin:${pipelines}/pipelines`)
      const reopened = page.frameLocator('iframe[title="Pipelines"]')
      await expect(
        reopened.getByRole('button', { name: 'Editor journey (r3)', exact: true })
      ).toBeVisible({ timeout: 30_000 })
      await press(reopened, 'Editor journey (r3)')
      await expect(reopened.getByRole('button', { name: 'Release notes work node' })).toBeVisible()
      await reopened.getByRole('button', { name: 'Release notes work node' }).click()
      await expect(reopened.getByLabel('Stage name')).toHaveValue('Release notes')
      await expect(reopened.getByLabel('Prompt')).toHaveValue('Write the release notes.')
      await expect(reopened.getByLabel('Cast 1 agent')).toHaveValue('codex')
      await expect(reopened.getByLabel('Cast 1 effort')).toHaveValue('high')
    })
  })
})
