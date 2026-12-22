import type { Page, TestInfo } from '@stablyai/playwright-test'
import { mkdir, realpath, symlink, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { buildPlugin, createPlugin } from '../../src/cli/plugin-build'
import type {} from '../../src/preload/api-types'
import type { FolderWorkspace } from '../../src/shared/folder-workspace-types'
import type { ProjectGroup } from '../../src/shared/project-group-types'
import { folderWorkspaceKey } from '../../src/shared/workspace-scope'
import { getE2ECompletedOnboardingProfile } from './helpers/e2e-completed-onboarding-profile'
import { expect, test } from './helpers/quirky-app'
import { pilotVersion } from './helpers/run-history-pilot'

const pluginId = 'review-queues'
const publisher = 'lab'
const pluginKey = `${publisher}.${pluginId}`
const slotId = 'review-queue'
const slotTitle = 'Review queues'
const panelTitle = 'Review queue details'
const boundFolderId = '30fdb7d1-51b9-4f69-8ca6-3e7812a7fbfe'
const ordinaryFolderId = '61df8fb1-0f40-4220-9756-f2b1944adccb'
const projectKey = folderWorkspaceKey(boundFolderId)
const unlinked = {
  projectKey,
  resourceId: 'release-notes',
  title: 'Release notes',
  description: 'Review the draft before publication.',
  badge: 'Queued'
}
const bound = {
  projectKey,
  resourceId: 'release-signoff',
  title: 'Release sign-off',
  description: 'Confirm the checklist before shipping.',
  workspaceKey: projectKey
}

async function buildReviewQueues(directory: string): Promise<string> {
  const root = await createPlugin(directory, pluginId, publisher)
  const modules = join(root, 'node_modules')
  await mkdir(join(modules, '@quirky'), { recursive: true })
  await symlink(join(root, 'sdk'), join(modules, '@quirky', 'plugin-sdk'), 'dir')
  await symlink(resolve('node_modules/esbuild'), join(modules, 'esbuild'), 'dir')
  await Promise.all([
    writeFile(
      join(root, 'quirky-plugin.json'),
      JSON.stringify({
        manifestVersion: 1,
        pluginApi: 2,
        id: pluginId,
        publisher,
        name: slotTitle,
        version: '1.0.0',
        engines: { quirky: '>=__FIRST_V2_HOST__' },
        main: 'worker.mjs',
        requires: {
          commands: 1,
          invocation: 1,
          projects: 1,
          'panels.project': 1,
          'panels.slots': 1,
          'ui.slots': 1,
          sidebar: 1
        },
        capabilities: [
          { kind: 'projects:read' },
          { kind: 'panel:invoke' },
          { kind: 'sidebar:contribute' }
        ],
        contributes: {
          panels: [{ id: 'home', title: panelTitle, entry: 'home.html', location: 'main' }],
          commands: [
            { id: 'panel.projects', title: 'List review queues', internal: true },
            { id: 'slot.workspace', title: 'Open review queue', internal: true }
          ],
          panelCommands: [{ id: 'panel.projects', access: 'projects' }],
          slots: [
            {
              id: slotId,
              title: slotTitle,
              icon: 'list',
              location: 'workspace',
              when: 'folder',
              panel: 'home',
              command: 'slot.workspace',
              sidebar: { command: 'panel.projects' }
            }
          ]
        }
      })
    ),
    writeFile(
      join(root, 'src/worker.ts'),
      `import { definePlugin } from '@quirky/plugin-sdk'
export default definePlugin({
  prepare(registry) {
    registry.command('slot.workspace', () => ({ opened: true }))
    registry.command('panel.projects', (context, input) => {
      const keys = context.invocation?.projectKeys
      if (keys?.length !== 1 || keys[0] !== ${JSON.stringify(projectKey)} || Object.keys(input).length) {
        throw new Error('Expected only the approved project and no workspace input')
      }
      return { sidebarItems: ${JSON.stringify([unlinked, bound])} }
    })
  }
})`
    ),
    writeFile(
      join(root, 'src/ui/home.html'),
      `<!-- quirky:inline theme.css -->
<main class="quirky-panel">
  <h1 aria-live="polite">Queue overview</h1>
  <p>Choose a review from the sidebar.</p>
  <button type="button">Back to overview</button>
</main>
<!-- quirky:inline queue.js -->`
    ),
    writeFile(
      join(root, 'src/ui/queue.js'),
      `import { onPanelSlot } from '@quirky/plugin-sdk/panel'
const entries = ${JSON.stringify([unlinked, bound].map(({ resourceId, title, description }) => ({ resourceId, title, description })))}
const heading = document.querySelector('h1')
const description = document.querySelector('p')
document.querySelector('button').addEventListener('click', () => {
  heading.textContent = 'Queue overview'
  description.textContent = 'Choose a review from the sidebar.'
})
onPanelSlot(({ slotId, projectKey, resourceId }) => {
  if (slotId !== ${JSON.stringify(slotId)} || projectKey !== ${JSON.stringify(projectKey)}) return
  const entry = entries.find((item) => item.resourceId === resourceId)
  if (!entry) return
  heading.textContent = entry.title
  description.textContent = entry.description
})`
    )
  ])
  await buildPlugin(root, pilotVersion)
  return root
}

test.use({
  seedTestRepo: false,
  quirkyAppExtraEnv: {
    QUIRKY_PLUGIN_PROJECT_SCOPES: JSON.stringify({ [pluginKey]: [projectKey] })
  },
  profileSetup: {
    prepare: async (userDataDir) => {
      const directory = await realpath(userDataDir)
      const now = Date.now()
      const group: ProjectGroup = {
        id: 'review-folders',
        name: 'Local folders',
        parentPath: directory,
        parentGroupId: null,
        createdFrom: 'folder-scan',
        tabOrder: 0,
        isCollapsed: false,
        color: null,
        createdAt: now,
        updatedAt: now
      }
      const folder = (id: string, name: string, path: string): FolderWorkspace => ({
        id,
        name,
        folderPath: join(directory, path),
        projectGroupId: group.id,
        linkedTask: null,
        comment: '',
        isArchived: false,
        isUnread: false,
        isPinned: false,
        sortOrder: 0,
        lastActivityAt: now,
        createdAt: now,
        updatedAt: now
      })
      const folderWorkspaces = [
        folder(boundFolderId, 'Release desk', 'release'),
        folder(ordinaryFolderId, 'Scratch folder', 'scratch')
      ]
      await Promise.all(folderWorkspaces.map(({ folderPath }) => mkdir(folderPath)))
      const profile = getE2ECompletedOnboardingProfile()
      await writeFile(
        join(directory, 'quirky-data.json'),
        JSON.stringify({
          ...profile,
          projectGroups: [group],
          folderWorkspaces,
          settings: {
            ...profile.settings,
            pluginSystemEnabled: true,
            devPluginPaths: [await buildReviewQueues(directory)],
            theme: 'dark',
            appThemeDark: 'graphite'
          }
        })
      )
    }
  }
})

async function capture(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  const cdp = await page.context().newCDPSession(page)
  try {
    await page.mouse.move(0, 0)
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' })
    const file = testInfo.outputPath('appearance-screenshots', `${name}.png`)
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, Buffer.from(data, 'base64'))
    await testInfo.attach(name, { path: file, contentType: 'image/png' })
  } finally {
    await cdp.detach()
  }
}

test('opens sidebar resources and reopens a bound folder dashboard without changing ordinary folder navigation', async ({
  quirkyPage: page
}, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const sidebar = page.locator('[data-worktree-sidebar]')
  const row = (key: string) => sidebar.locator(`[role="option"][data-worktree-id="${key}"]`)
  const boundRow = row(projectKey)
  const ordinaryRow = row(folderWorkspaceKey(ordinaryFolderId))
  await ordinaryRow.click()
  await expect(ordinaryRow).toHaveAttribute('aria-current', 'page')

  const resources = page.getByRole('region', { name: 'Plugin resources', exact: true })
  await expect(resources.getByRole('button', { name: slotTitle, exact: true })).toHaveCount(0)
  await page.evaluate(async (key) => {
    const entry = (await window.api.plugins.list()).find((plugin) => plugin.pluginKey === key)
    if (!entry?.consentFingerprint) {
      throw new Error(entry?.error ?? `Missing consent review for ${key}`)
    }
    await window.api.plugins.consent({
      pluginKey: key,
      reviewedFingerprint: entry.consentFingerprint,
      decision: 'approve'
    })
  }, pluginKey)

  const section = resources.getByRole('button', { name: slotTitle, exact: true })
  const unlinkedRow = resources.getByRole('button', { name: unlinked.title, exact: true })
  await expect(section).toBeVisible({ timeout: 30_000 })
  await expect(unlinkedRow).toBeVisible()
  await expect(unlinkedRow).toContainText(unlinked.description)
  await expect(unlinkedRow).toContainText(unlinked.badge)
  await expect(resources.getByRole('button', { name: bound.title, exact: true })).toHaveCount(0)
  await section.click()
  await expect(unlinkedRow).toBeHidden()
  await section.click()
  await expect(unlinkedRow).toBeVisible()
  await capture(page, testInfo, 'plugin-sidebar-before-navigation')

  const iframe = `iframe[title="${panelTitle}"]`
  const boundBody = `[data-tab-group-body-id][data-worktree-id="${projectKey}"]`
  const panel = page.frameLocator(`${boundBody} ${iframe}:visible`)
  const dashboard = panel.getByRole('heading', { name: bound.title, exact: true })
  await boundRow.click()
  await expect(boundRow).toHaveAttribute('aria-current', 'page')
  await expect(dashboard).toBeVisible()
  await expect(panel.getByText(bound.description)).toBeVisible()

  await unlinkedRow.click()
  await expect(panel.getByRole('heading', { name: unlinked.title, exact: true })).toBeVisible()
  await expect(panel.getByText(unlinked.description)).toBeVisible()

  // hidden Electron frames can lose pointer input, and this checks navigation, not hit testing
  await panel.getByRole('button', { name: 'Back to overview' }).dispatchEvent('click')
  await expect(panel.getByRole('heading', { name: 'Queue overview', exact: true })).toBeVisible()
  await boundRow.click()
  await expect(dashboard).toBeVisible()
  await expect(page.locator(`${boundBody} ${iframe}`)).toHaveCount(1)
  await capture(page, testInfo, 'plugin-sidebar-after-navigation')

  await ordinaryRow.click()
  await expect(ordinaryRow).toHaveAttribute('aria-current', 'page')
  await expect(page.locator(`${iframe}:visible`)).toHaveCount(0)
})
