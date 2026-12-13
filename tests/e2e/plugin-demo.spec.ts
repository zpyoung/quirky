/**
 * Invariant: the documented hello-quirky plugin stays inert before visible
 * consent, then its panel, worker command, and event subscription all work.
 */

import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  buildPilot,
  pilotVersion,
  pilotEnv,
  pilotPipeline,
  prepareWorkstream
} from './helpers/run-history-pilot'
import { buildPlugin } from '../../src/cli/plugin-build'
import type { Page } from '@stablyai/playwright-test'
import { expect, test } from './helpers/quirky-app'
import { removeWorktreeViaStore } from './helpers/dead-terminal'

async function capturePlugin(page: Page, name: string): Promise<void> {
  const cdp = await page.context().newCDPSession(page)
  try {
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' })
    const folder = test.info().outputPath('appearance-screenshots')
    await mkdir(folder, { recursive: true })
    await writeFile(join(folder, `${name}.png`), Buffer.from(data, 'base64'))
  } finally {
    await cdp.detach()
  }
}

async function openPluginSettings(page: Page): Promise<void> {
  await page.evaluate(() => {
    const state = window.__store?.getState()
    if (!state) {
      throw new Error('store unavailable')
    }
    state.openSettingsTarget({ pane: 'plugins', repoId: null })
    state.openSettingsPage()
  })
  await expect(page.locator('[data-settings-section="plugins"]')).toBeVisible()
}

async function openDemoPanel(page: Page): Promise<void> {
  await page.evaluate(() => {
    const state = window.__store?.getState()
    if (!state) {
      throw new Error('store unavailable')
    }
    state.closeSettingsPage()
    if (!state.rightSidebarOpen) {
      state.toggleRightSidebar()
    }
  })
  const panelButton = page.getByRole('button', { name: 'Hello Quirky', exact: true })
  await expect(panelButton).toBeVisible({ timeout: 15_000 })
  await panelButton.click()
  const frame = page.frameLocator('iframe[title="Hello Quirky"]')
  await expect(frame.getByRole('heading', { name: 'Hello Quirky 👋' })).toBeVisible()
  await expect(frame.locator('meta[http-equiv="Content-Security-Policy"]')).toHaveAttribute(
    'content',
    /default-src 'none'/
  )
}

async function createWorktree(page: Page, name: string): Promise<string> {
  await page.waitForFunction(
    () => {
      const state = window.__store?.getState()
      return Boolean(state && Object.values(state.worktreesByRepo).flat().length > 0)
    },
    undefined,
    { timeout: 15_000 }
  )
  return page.evaluate(async (worktreeName) => {
    const state = window.__store?.getState()
    if (!state) {
      throw new Error('store unavailable')
    }
    const worktrees = Object.values(state.worktreesByRepo).flat()
    const active =
      worktrees.find((worktree) => worktree.id === state.activeWorktreeId) ?? worktrees[0]
    if (!active) {
      throw new Error('active worktree was not found')
    }
    const result = await state.createWorktree(active.repoId, worktreeName)
    return result.worktree.id
  }, name)
}

test('runs hello-quirky panel, command, and event behind visible consent', async ({
  quirkyPage
}) => {
  const tempRoot = await mkdtemp(join(tmpdir(), 'quirky-hello-plugin-e2e-'))
  const pluginRoot = join(tempRoot, 'hello-quirky')
  let createdWorktreeId: string | null = null
  await cp(join(process.cwd(), 'examples', 'plugins', 'hello-quirky'), pluginRoot, {
    recursive: true
  })

  try {
    const installed = await quirkyPage.evaluate(async (sourcePath) => {
      const settings = await window.api.settings.set({ pluginSystemEnabled: true })
      window.__store?.setState({ settings })
      const result = await window.api.plugins.install({ kind: 'local-path', path: sourcePath })
      if (!result.ok) {
        throw new Error(result.error)
      }
      const pending = (await window.api.plugins.refresh()).find(
        (entry) => entry.pluginKey === result.pluginKey
      )
      if (!pending) {
        throw new Error('installed plugin was not listed')
      }
      let blocked = false
      try {
        await window.api.plugins.invokeCommand({
          pluginKey: result.pluginKey,
          commandId: 'hello-ping',
          args: { source: 'before-consent' }
        })
      } catch {
        blocked = true
      }
      return { pluginKey: result.pluginKey, status: pending.status, blocked }
    }, pluginRoot)

    expect(installed.status).toBe('pending')
    expect(installed.blocked).toBe(true)

    await openPluginSettings(quirkyPage)
    await quirkyPage.getByRole('tab', { name: /^Installed/ }).click()
    const row = quirkyPage.locator(`[data-plugin-key="${installed.pluginKey}"]`)
    await expect(row).toContainText('Needs review')
    await row.getByRole('button', { name: 'Review & enable' }).click()
    const consent = quirkyPage.getByRole('dialog', { name: 'Review permissions' })
    await expect(consent).toBeVisible()
    await expect(consent).toContainText('Local folder')
    await expect(consent).toContainText('full access to your files, network, and other processes')
    await consent.evaluate(async (dialog) => {
      await Promise.allSettled(dialog.getAnimations().map((animation) => animation.finished))
    })
    await capturePlugin(quirkyPage, 'plugin-consent')
    await expect(consent.getByRole('button', { name: 'Keep Disabled' })).toBeFocused()
    await consent.getByRole('button', { name: 'Enable plugin' }).click()
    await expect(consent).toBeHidden()
    await expect(row).toContainText('Enabled')

    const commandResults = await quirkyPage.evaluate(async (pluginKey) => {
      const first = await window.api.plugins.invokeCommand({
        pluginKey,
        commandId: 'hello-ping',
        args: { source: 'e2e' }
      })
      const second = await window.api.plugins.invokeCommand({
        pluginKey,
        commandId: 'hello-ping',
        args: { source: 'e2e' }
      })
      return { first, second }
    }, installed.pluginKey)
    expect(commandResults.first).toEqual({ pong: true, count: 1, args: { source: 'e2e' } })
    expect(commandResults.second).toEqual({ pong: true, count: 2, args: { source: 'e2e' } })

    await quirkyPage.evaluate(async (sourcePath) => {
      const settings = await window.api.settings.set({ devPluginPaths: [sourcePath] })
      window.__store?.setState({ settings })
      await window.api.plugins.refresh()
    }, pluginRoot)

    await expect(row).toContainText('Revision')
    await capturePlugin(quirkyPage, 'plugin-development')
    await openDemoPanel(quirkyPage)

    const workerPath = join(pluginRoot, 'main.mjs')
    const dependencyPath = join(pluginRoot, 'answer.mjs')
    const ping = () =>
      quirkyPage.evaluate(
        (pluginKey) => window.api.plugins.invokeCommand({ pluginKey, commandId: 'hello-ping' }),
        installed.pluginKey
      )
    await writeFile(dependencyPath, 'export const answer = 1')
    const worker = await readFile(workerPath, 'utf8')
    const source = [
      "import {answer} from './answer.mjs'",
      worker.replace('pong: true', 'pong: answer, instance: process.pid')
    ].join('\n')
    await writeFile(workerPath, source)
    await expect.poll(ping, { timeout: 15000 }).toMatchObject({ pong: 1 })
    const first = await ping()
    await writeFile(workerPath, source.replace('pong: answer', 'pong: answer + 10'))
    await expect.poll(ping, { timeout: 15000 }).toMatchObject({ pong: 11 })
    const second = await ping()
    await writeFile(dependencyPath, 'export const answer = 2')
    await expect.poll(ping, { timeout: 15000 }).toMatchObject({ pong: 12 })
    const third = await ping()
    const instance = (result: unknown) => {
      if (!result || typeof result !== 'object' || !('instance' in result)) {
        throw new Error('missing worker PID')
      }
      return result.instance
    }
    expect(new Set([first, second, third].map(instance)).size).toBe(3)

    const panelPath = join(pluginRoot, 'panel.html')
    const panelHtml = await readFile(panelPath, 'utf8')
    await writeFile(panelPath, panelHtml.replace('Hello Quirky 👋', 'Hello Quirky reloaded'))
    await expect(
      quirkyPage.frameLocator('iframe[title="Hello Quirky"]').getByRole('heading', {
        name: 'Hello Quirky reloaded'
      })
    ).toBeVisible({ timeout: 15_000 })

    expect(instance(await ping())).toBe(instance(third))
    await capturePlugin(quirkyPage, 'plugin-reload')
    createdWorktreeId = await createWorktree(quirkyPage, `plugin-event-${Date.now()}`)
    await expect
      .poll(
        () =>
          quirkyPage.evaluate(
            async ({ pluginKey, worktreeId }) =>
              (await window.api.plugins.getLogs({ pluginKey })).some(
                (entry) =>
                  entry.line.includes('worktree created:') && entry.line.includes(worktreeId)
              ),
            { pluginKey: installed.pluginKey, worktreeId: createdWorktreeId! }
          ),
        { timeout: 15_000 }
      )
      .toBe(true)
  } finally {
    try {
      if (createdWorktreeId) {
        await removeWorktreeViaStore(quirkyPage, createdWorktreeId)
      }
    } finally {
      await rm(tempRoot, { recursive: true, force: true })
    }
  }
})

test.describe('API 2 development project', () => {
  test.use({
    quirkyAppExtraEnv: pilotEnv,
    profileSetup: { prepare: (directory) => prepareWorkstream(directory, false) }
  })

  test('opens the Follow-ups queue through a native slot and revokes access on disable', async ({
    quirkyPage: page
  }) => {
    const base = await mkdtemp(join(tmpdir(), 'quirky-follow-ups-'))
    const key = 'lab.follow-ups'
    try {
      const { root, first } = await buildPilot(base, 'follow-ups')
      await page.evaluate(async () => {
        const settings = await window.api.settings.set({ pluginSystemEnabled: true })
        window.__store?.setState({ settings })
        await window.api.plugins.refresh()
      })
      await openPluginSettings(page)
      await page.getByRole('tab', { name: /^Installed/ }).click()
      await page.getByRole('button', { name: 'Install plugin', exact: true }).click()
      const install = page.getByRole('dialog', { name: 'Install plugin' })
      await install.locator('#plugin-local-path').fill(root)
      await install.getByRole('button', { name: 'Preview API 2' }).click()
      await expect(install).toContainText(first.hash)
      await install.evaluate(async (el) => {
        await Promise.allSettled(el.getAnimations().map((a) => a.finished))
      })
      await capturePlugin(page, 'plugin-release-preview')
      await install.getByRole('button', { name: 'Link folder' }).click()
      const row = page.locator('[data-plugin-key="lab.follow-ups"]')
      const consent = page.getByRole('dialog', { name: 'Review permissions' })
      await expect(consent).toContainText('Provider charges may apply')
      await expect(consent).toContainText('owner approval')
      await consent.getByRole('button', { name: 'Enable plugin' }).click()
      await row.getByRole('button', { name: 'Review issue drafts' }).click()
      const drafts = page.getByRole('dialog', { name: 'Review issue drafts' })
      await expect(drafts).toContainText('No drafts', { timeout: 15000 })
      await drafts.evaluate(async (element) => {
        await Promise.allSettled(element.getAnimations().map((animation) => animation.finished))
      })
      await capturePlugin(page, 'plugin-proposal-review')
      await page.keyboard.press('Escape')
      await expect(drafts).not.toBeVisible()
      await row.getByRole('button', { name: 'Follow-ups', exact: true }).click()
      await page.evaluate(() => window.__store?.getState().closeSettingsPage())
      const frame = page.frameLocator('iframe[title="Follow-ups"]')
      await expect(frame.getByRole('status')).toHaveText('No reminders yet.', { timeout: 15000 })
      await capturePlugin(page, 'plugin-follow-ups')
      await page.evaluate(
        async (pluginKey) => window.api.plugins.setEnabled({ pluginKey, enabled: false }),
        key
      )
      await expect(page.locator('iframe[title="Follow-ups"]')).toHaveCount(0)
      await expect(
        page.evaluate(
          (pluginKey) => window.api.plugins.invokeCommand({ pluginKey, commandId: 'queue.list' }),
          key
        )
      ).rejects.toThrow()
      await openPluginSettings(page)
      await page.getByRole('tab', { name: /^Installed/ }).click()
      await row.getByRole('button', { name: 'Delete plugin data' }).click()
      const purge = page.getByRole('dialog', { name: /Delete plugin data/ })
      await expect(purge).toContainText('demo-project')
      await purge.evaluate(async (element) => {
        await Promise.allSettled(element.getAnimations().map((animation) => animation.finished))
      })
      await capturePlugin(page, 'plugin-data-purge')
      await purge.getByRole('button', { name: 'Delete permanently' }).click()
      await expect(purge).not.toBeVisible()
    } finally {
      await rm(base, { recursive: true, force: true })
    }
  })
  test('links a separate Run History project, switches a live worker and rolls back', async ({
    quirkyPage: page
  }) => {
    const base = await mkdtemp(join(tmpdir(), 'quirky-run-history-'))
    const key = 'lab.run-history'
    try {
      const { root, first } = await buildPilot(base)
      await linkPilot(page, root)
      await openPluginSettings(page)
      await page.getByRole('tab', { name: /^Installed/ }).click()
      const row = page.locator('[data-plugin-key="lab.run-history"]')
      await row.getByRole('button', { name: 'Review & enable' }).click()
      const consent = page.getByRole('dialog', { name: 'Review permissions' })
      await expect(consent).toContainText('demo-project')
      await expect(consent).toContainText('Receive changes to pipeline runs')
      await expect(consent).toContainText('future builds')
      await expect(consent).toContainText('quirky-run-history-')
      await consent.evaluate(async (dialog) => {
        await Promise.allSettled(dialog.getAnimations().map((animation) => animation.finished))
      })
      await capturePlugin(page, 'plugin-development-consent')
      await consent.getByRole('button', { name: 'Enable plugin' }).click()
      await expect(row).toContainText('Enabled')
      await page.evaluate(() => window.__store?.getState().closeSettingsPage())
      const invoke = () =>
        page.evaluate(
          (pluginKey) => window.api.plugins.invokeCommand({ pluginKey, commandId: 'history.list' }),
          key
        )
      await expect(invoke()).resolves.toEqual({ runs: [], cursor: null, coverage: 'history' })
      await page.evaluate(() => window.__store?.getState().openModal('worktree-palette'))
      const palette = page
        .getByRole('dialog')
        .filter({ has: page.getByRole('heading', { name: 'Jump to...' }) })
      await palette.getByRole('combobox').fill('Open Run History')
      await palette
        .locator('[data-value="quick-action:plugin-panel:plugin:lab.run-history/history"]')
        .click()
      const frame = page.frameLocator('iframe[title="Run History"]')
      await expect(frame.getByRole('status')).toContainText('No matching runs')
      await page.evaluate(async (definition) => {
        await window.api.workstreams.pipelineSaveDefinition({ id: definition.id, definition })
        await window.api.workstreams.pipelineApply({ id: 'ws_pilot', pipelineId: definition.id })
      }, pilotPipeline)
      await expect(frame.getByText('review · open')).toBeVisible({ timeout: 15000 })
      await frame.locator('#filter').selectOption('running')
      await expect
        .poll(() =>
          page.evaluate(
            (pluginKey) =>
              window.api.plugins.invokeCommand({ pluginKey, commandId: 'history.filter' }),
            key
          )
        )
        .toMatchObject({ value: 'running' })
      const selected = frame.locator('#runs button').first()
      await selected.click()
      const runId = await selected.getAttribute('data-run')
      await expect
        .poll(() =>
          page.evaluate(
            (pluginKey) =>
              window.api.plugins.invokeCommand({ pluginKey, commandId: 'history.filter' }),
            key
          )
        )
        .toMatchObject({ view: { version: 1, selected: runId } })
      await capturePlugin(page, 'plugin-history')
      const worker = join(root, 'src', 'worker.ts')
      const source = await readFile(worker, 'utf8')
      await writeFile(
        worker,
        source.replace(
          'cursor: cursor(input) })',
          'cursor: cursor(input) }).then(page => ({ ...page, build: 2 }))'
        )
      )
      const ui = join(root, 'src', 'ui', 'history.html')
      await writeFile(ui, (await readFile(ui, 'utf8')).replace('Saved runs', 'Recent runs'))
      const second = await buildPlugin(root, pilotVersion)
      await expect.poll(invoke, { timeout: 15000 }).toMatchObject({ build: 2 })
      await expect(frame.getByText(/Recent runs/)).toBeVisible()
      await expect(frame.locator('#filter')).toHaveValue('running')
      await expect(frame.locator('#runs [aria-pressed=true]')).toHaveAttribute('data-run', runId!)
      const status = () =>
        page.evaluate(
          async (pluginKey) =>
            (await window.api.plugins.list()).find((row) => row.pluginKey === pluginKey),
          key
        )
      expect((await status())?.revision).toBe(second.hash)
      await page.evaluate(() =>
        window.api.workstreams.pipelineSwitch({
          id: 'ws_pilot',
          pipelineId: 'pilot',
          startStageId: 'review'
        })
      )
      await expect
        .poll(invoke)
        .toMatchObject({ runs: [{ status: 'running' }, { status: 'stopped' }] })
      const goodPanel = await readFile(ui, 'utf8')
      await writeFile(
        ui,
        `${goodPanel}<script>throw new Error("fixture failed to render")</script>`
      )
      const rejected = await buildPlugin(root, pilotVersion)
      await expect
        .poll(async () => (await status())?.failedRevision, { timeout: 15000 })
        .toBe(rejected.hash)
      await expect(frame.getByText(/Recent runs/)).toBeVisible()
      await expect(invoke()).resolves.toMatchObject({ build: 2 })
      await writeFile(ui, goodPanel)
      await writeFile(worker, 'export default {prepare(){}}')
      const broken = await buildPlugin(root, pilotVersion)
      await expect
        .poll(async () => (await status())?.failedRevision, { timeout: 15000 })
        .toBe(broken.hash)
      await expect(invoke()).resolves.toMatchObject({ build: 2 })
      await page.evaluate(async (pluginKey) => {
        const active = (await window.api.plugins.list()).find((row) => row.pluginKey === pluginKey)
        if (!active?.generation || !window.api.plugins.manage) {
          throw new Error('no active revision')
        }
        await window.api.plugins.manage({
          action: 'rollback',
          pluginKey,
          expectedGeneration: active.generation
        })
      }, key)
      expect(await status()).toMatchObject({ revision: first.hash, paused: true })
      await expect(invoke()).resolves.toMatchObject({
        runs: [{ status: 'running' }, { status: 'stopped' }],
        coverage: 'history'
      })
      await expect(frame.getByText(/Saved runs/)).toBeVisible()
    } finally {
      await rm(base, { recursive: true, force: true })
    }
  })
})

async function linkPilot(page: Page, root: string) {
  await page.evaluate(async (path) => {
    const settings = await window.api.settings.set({ pluginSystemEnabled: true })
    window.__store?.setState({ settings })
    await window.api.plugins.refresh()
    const manage = window.api.plugins.manage
    if (!manage) {
      throw new Error('missing management API')
    }
    const { pluginKey, hash, generation } = await manage({
      action: 'preview',
      source: { kind: 'folder', path }
    })
    if (!hash) {
      throw new Error('missing release hash')
    }
    await manage({ action: 'link', pluginKey, path, hash, expectedGeneration: generation })
  }, root)
}
