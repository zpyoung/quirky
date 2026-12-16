import type { Page } from '@stablyai/playwright-test'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import type {} from '../../../src/preload/api-types'
import type {} from './runtime-types'
import { folderWorkspaceKey } from '../../../src/shared/workspace-scope'
import { test, expect } from './quirky-app'

const key = 'quirky.workstreams'
const workstreamName = 'Checkout Cutover'
const workstreamListButton = /Checkout Cutover/
const workstreamsFrame = 'iframe[title="Workstreams"]:visible'

const workspaceRoutesResult = z.object({
  workspaceRoutes: z.array(
    z.object({ workstreamId: z.string(), homePath: z.string().min(1), hostId: z.string() })
  )
})

async function registerWorkstreamFolder(page: Page, workstreamId: string): Promise<string> {
  const result = await page.evaluate(
    (pluginKey) =>
      window.api.plugins.invokeCommand({ pluginKey, commandId: 'panel.projects', args: {} }),
    key
  )
  const { workspaceRoutes } = workspaceRoutesResult.parse(result)
  const home = workspaceRoutes.find(
    (route) => route.workstreamId === workstreamId && route.hostId === 'local'
  )
  if (!home) {
    throw new Error(`No local home route for Workstream ${workstreamId}`)
  }

  const folderId = await page.evaluate(
    async ({ folderPath, name }) => {
      const state = window.__store?.getState()
      if (!state) {
        throw new Error('Workspace store is unavailable')
      }
      const group = await window.api.projectGroups.create({
        name: 'Workstream homes',
        parentPath: folderPath,
        createdFrom: 'folder-scan'
      })
      await state.fetchProjectGroups({ runtimeEnvironmentId: null, throwOnError: true })
      const folder = await state.createFolderWorkspace(
        { projectGroupId: group.id, name, folderPath },
        { runtimeEnvironmentId: null }
      )
      if (!folder) {
        throw new Error('Could not register the Workstream home as a folder workspace')
      }
      return folder.id
    },
    { folderPath: home.homePath, name: workstreamName }
  )
  return folderWorkspaceKey(folderId)
}

export type WorkstreamsLiveDevJourney = {
  initial: string
  changed: string
  reloadMs: number
  draftPreserved: boolean
  liaisonPolicyUpdated: boolean
  syntaxRejected: boolean
  rejected: string
  rolledBack: string
  resumed: string
  unlinked: boolean
}

export async function exerciseWorkstreamsPanel(
  page: Page,
  root: string,
  first: { hash: string },
  rebuild: () => Promise<{ hash: string }>,
  getDevDiagnostics: () => string,
  resetDevDiagnostics: () => void
): Promise<WorkstreamsLiveDevJourney> {
  const frame = page.frameLocator(workstreamsFrame)
  const click = async (name: string | RegExp, target = frame) => {
    const button = target.getByRole('button', { name, exact: typeof name === 'string' })
    await expect(button).toBeVisible({ timeout: 20000 })
    await expect(button).toBeEnabled()
    await button.dispatchEvent('click')
  }

  // Wait for Workstreams dashboard to load cleanly
  await expect(frame.getByRole('button', { name: 'Create', exact: true })).toBeVisible({
    timeout: 30000
  })

  const cdp = await page.context().newCDPSession(page)
  const capture = async (name: string, target = frame) => {
    await target.locator('main').evaluate(async () => {
      await document.fonts.ready
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 1500)
        requestAnimationFrame(() =>
          requestAnimationFrame(() => {
            clearTimeout(timer)
            resolve()
          })
        )
      })
    })
    await cdp.send('Page.captureScreenshot', { format: 'png' })
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' })
    const dir = test.info().outputPath('appearance-screenshots')
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, `${name}.png`), Buffer.from(data, 'base64'))
  }

  try {
    // Create a manual workstream via the dashboard UI
    await frame.getByLabel('Workstream name').fill(workstreamName)
    await frame.getByLabel('Goal or brief').fill('Ship Workstreams plugin cleanly')
    await click('Create')
    const heading = frame.getByRole('heading', { name: workstreamName, exact: true })
    await expect(heading).toBeVisible({ timeout: 20000 })
    await expect(frame.getByText(/Liaison unavailable; routed directly to owner\./)).toBeVisible({
      timeout: 15000
    })
    await click(/All workstreams/)
    const workstreamId = await frame
      .getByRole('button', { name: workstreamListButton })
      .getAttribute('data-workstream')
    if (!workstreamId) {
      throw new Error('Could not identify the created Workstream')
    }
    await click(workstreamListButton)
    await expect(heading).toBeVisible()
    await expect(frame.getByText('Ship Workstreams plugin cleanly')).toBeVisible()
    await expect(frame.getByText('No tasks yet')).toBeVisible()
    await frame.getByLabel('Add a task…').fill('Validate cutover')
    await click('Add task')
    const progress = frame.getByRole('progressbar', { name: 'Tasks completed' })
    await expect(progress).toHaveAttribute('value', '0')
    await click('Complete')
    await expect(progress).toHaveAttribute('value', '1')
    await capture('workstreams-dashboard')

    // Check Decisions and Archive tabs render cleanly
    await frame.getByRole('tab', { name: 'Decisions' }).dispatchEvent('click')
    await capture('workstreams-decisions')
    await frame.getByRole('tab', { name: 'Archive' }).dispatchEvent('click')
    await capture('workstreams-archive')
    await frame.getByRole('tab', { name: 'Active' }).dispatchEvent('click')
    await expect(heading).toBeVisible({ timeout: 15000 })

    // Type an unsent task draft and verify it survives hot reload
    const draftText = 'Unsent draft survives hot reload'
    const todoInput = frame.getByLabel('Add a task…')
    await expect(todoInput).toBeVisible({ timeout: 15000 })
    await todoInput.fill(draftText)

    // Live edit BOTH dashboard UI and liaison routing policy under quirky plugin dev
    const htmlPath = join(root, 'src/ui/workstreams.html')
    const localesPath = join(root, 'src/ui/locales.js')
    const decisionsPath = join(root, 'src/domain/workstream-decisions.ts')
    const workerPath = join(root, 'src/worker.ts')

    const originalHtml = await readFile(htmlPath, 'utf8')
    const originalLocales = await readFile(localesPath, 'utf8')
    const originalDecisions = await readFile(decisionsPath, 'utf8')
    const originalWorker = await readFile(workerPath, 'utf8')

    const updatedPolicyNotice = 'Liaison policy v2: direct owner fallback active.'
    const started = Date.now()
    await writeFile(htmlPath, originalHtml.replace('>Refresh<', '>Reload workstreams<'))
    await writeFile(
      localesPath,
      originalLocales.replace("refresh: 'Refresh'", "refresh: 'Reload workstreams'")
    )
    await writeFile(
      decisionsPath,
      originalDecisions.replace(
        'Liaison unavailable; routed directly to owner.',
        updatedPolicyNotice
      )
    )

    const changed = await rebuild()
    expect(changed.hash).not.toBe(first.hash)

    await expect(
      frame.getByRole('button', { name: 'Reload workstreams', exact: true })
    ).toBeVisible({ timeout: 30000 })
    const reloadMs = Date.now() - started

    // Verify workstream state, updated liaison routing policy, and unsent draft all survived reload
    await expect(heading).toBeVisible({ timeout: 15000 })
    await expect(frame.getByText(new RegExp(updatedPolicyNotice.replace('.', '\\.')))).toBeVisible({
      timeout: 15000
    })
    await expect(frame.getByLabel('Add a task…')).toHaveValue(draftText, { timeout: 15000 })
    await capture('workstreams-reloaded')

    const status = () =>
      page.evaluate(
        async (pluginKey) =>
          (await window.api.plugins.list()).find((p) => p.pluginKey === pluginKey),
        key
      )

    const manage = (action: 'rollback' | 'resume' | 'unlink') =>
      page.evaluate(
        async ({ action, pluginKey }) => {
          const active = (await window.api.plugins.list()).find((p) => p.pluginKey === pluginKey)
          if (!active?.generation || !window.api.plugins.manage) {
            throw new Error(`No active revision for ${action}`)
          }
          return window.api.plugins.manage({
            action,
            pluginKey,
            expectedGeneration: active.generation
          })
        },
        { action, pluginKey: key }
      )

    // 1. Real syntax error: dev watcher rejects build, ready.json & active revision stay unchanged
    const readyFile = join(root, '.quirky', 'ready.json')
    const previousReady = await readFile(readyFile, 'utf8')
    resetDevDiagnostics()
    await writeFile(workerPath, 'export default { prepare(')
    await expect
      .poll(() => getDevDiagnostics(), { timeout: 25000 })
      .toMatch(/build failed|\[error\]|expected/i)
    expect(await readFile(readyFile, 'utf8')).toBe(previousReady)
    expect((await status())?.revision).toBe(changed.hash)

    // 2. Runtime prepare failure: candidate builds, host rejects it and retains working build
    await writeFile(
      workerPath,
      'export default { prepare() { throw new Error("Rejected liaison routing build") } }'
    )
    const broken = await rebuild()
    await expect
      .poll(async () => (await status())?.failedRevision, { timeout: 25000 })
      .toBe(broken.hash)
    expect((await status())?.revision).toBe(changed.hash)
    await expect(
      frame.getByRole('button', { name: 'Reload workstreams', exact: true })
    ).toBeVisible()

    // 3. Restore valid source, verify failedRevision clears
    await writeFile(workerPath, originalWorker)
    const restored = await rebuild()
    expect(restored.hash).toBe(changed.hash)
    await expect.poll(async () => (await status())?.failedRevision, { timeout: 25000 }).toBeFalsy()

    // 4. Rollback to first working revision (paused tracking), verify UI reverts to Refresh
    await manage('rollback')
    await expect.poll(status, { timeout: 20000 }).toMatchObject({
      revision: first.hash,
      paused: true
    })
    await expect(frame.getByRole('button', { name: 'Refresh', exact: true })).toBeVisible({
      timeout: 20000
    })

    // 5. Resume tracking, verify latest working revision (changed.hash) activates again
    await manage('resume')
    await expect.poll(status, { timeout: 20000 }).toMatchObject({
      revision: changed.hash,
      paused: false
    })
    await expect(
      frame.getByRole('button', { name: 'Reload workstreams', exact: true })
    ).toBeVisible({ timeout: 20000 })

    await test.step('opens and reopens the Workstream dashboard from its sidebar folder', async () => {
      const folderKey = await registerWorkstreamFolder(page, workstreamId)
      const workspace = `[data-worktree-id=${JSON.stringify(folderKey)}]`
      const row = page.locator(`[data-worktree-sidebar] [role="option"]${workspace}`)
      const folderFrame = page.frameLocator(
        `[data-tab-group-body-id]${workspace} ${workstreamsFrame}`
      )
      const dashboard = folderFrame.getByRole('heading', { name: workstreamName, exact: true })

      await row.click()
      await expect(row).toHaveAttribute('aria-current', 'page')
      await expect(dashboard).toBeVisible({ timeout: 20000 })

      await click(/All workstreams/, folderFrame)
      await expect(folderFrame.getByRole('button', { name: workstreamListButton })).toBeVisible()
      await row.click()
      await expect(dashboard).toBeVisible({ timeout: 20000 })
      await page.mouse.move(0, 0)
      await capture('workstreams-sidebar-dashboard', folderFrame)
    })

    // 6. Unlink local development folder cleanly without losing state
    await manage('unlink')
    await expect.poll(async () => Boolean((await status())?.isDev), { timeout: 20000 }).toBe(false)

    const outcome: WorkstreamsLiveDevJourney = {
      initial: first.hash,
      changed: changed.hash,
      reloadMs,
      draftPreserved: true,
      liaisonPolicyUpdated: true,
      syntaxRejected: true,
      rejected: broken.hash,
      rolledBack: first.hash,
      resumed: changed.hash,
      unlinked: true
    }
    console.log(JSON.stringify(outcome))
    return outcome
  } finally {
    await cdp.detach()
  }
}
