import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { runProcess } from '@quirky/process-host'
import type { Page } from '@stablyai/playwright-test'
import { z } from 'zod'
import { buildIssuePilot } from './helpers/issue-plugin-build'
import { fixtureMap, MAP_FILE, mappedFiles, original } from './helpers/ownership-map-fixture'
import { expect, test } from './helpers/quirky-app'
import { linkPilot } from './helpers/run-history-pilot'

const projectKey = 'project:repo:pilot'
const ownership = 'quirky.ownership'
const workstreams = 'quirky.workstreams'
const RETRY_LOOP = 'plugins/issues/src/workflows/launch-retry.ts'

async function git(cwd: string, ...args: string[]) {
  const result = await runProcess({
    program: 'git',
    args: ['-c', 'user.name=Pilot', '-c', 'user.email=pilot@example.invalid', ...args],
    cwd,
    env: process.env,
    timeoutMs: 60000
  })
  if (result.code !== 0) {
    throw new Error(result.stderr || result.stdout)
  }
}

async function put(root: string, path: string, content: string) {
  await mkdir(dirname(join(root, path)), { recursive: true })
  await writeFile(join(root, path), content)
}

test.use({
  quirkyAppExtraEnv: {
    QUIRKY_PLUGIN_PROJECT_SCOPES: JSON.stringify({
      [ownership]: [projectKey],
      [workstreams]: [projectKey]
    })
  },
  profileSetup: {
    prepare: async (directory) => {
      const path = join(await realpath(directory), 'project')
      const map = fixtureMap()
      for (const file of mappedFiles(map)) {
        await put(path, file, original(file))
      }
      await put(path, MAP_FILE, JSON.stringify(map))
      await git(path, 'init', '--quiet', '-b', 'main')
      await git(path, 'add', '-A')
      await git(path, 'commit', '--quiet', '-m', 'Disposable workspace')
      await git(path, 'update-ref', 'refs/remotes/origin/main', 'HEAD')
      const data = join(directory, 'quirky-data.json')
      const profile = JSON.parse(await readFile(data, 'utf8'))
      profile.repos = [
        { id: 'pilot', path, displayName: 'Pilot', badgeColor: 'blue', addedAt: Date.now() }
      ]
      profile.settings = { ...profile.settings, pluginSystemEnabled: true }
      await writeFile(data, JSON.stringify(profile))
    }
  }
})

const listed = (page: Page, pluginKey: string) =>
  page.evaluate(
    async (pluginKey) =>
      (await window.api.plugins.list()).find((entry) => entry.pluginKey === pluginKey),
    pluginKey
  )

async function approve(page: Page, pluginKey: string) {
  const plugin = await listed(page, pluginKey)
  if (!plugin?.consentFingerprint) {
    throw new Error(`Missing plugin: ${pluginKey}`)
  }
  await page.evaluate(
    ({ pluginKey, reviewedFingerprint }) =>
      window.api.plugins.consent({ pluginKey, reviewedFingerprint, decision: 'approve' }),
    { pluginKey, reviewedFingerprint: plugin.consentFingerprint }
  )
}

async function installPacked(page: Page, path: string, hash: string) {
  await page.evaluate(
    async ({ path, hash }) => {
      const { manage } = window.api.plugins
      if (!manage) {
        throw new Error('Missing plugin management')
      }
      const source = { kind: 'folder' as const, path }
      const preview = await manage({ action: 'preview', source })
      await manage({
        action: 'apply',
        pluginKey: preview.pluginKey,
        source,
        hash,
        expectedGeneration: preview.generation
      })
    },
    { path, hash }
  )
}

test('the packed Ownership plugin finds a second implementation in a real worktree, and Workstreams runs without it', async ({
  electronApp,
  registerPostElectronShutdownCleanup
}) => {
  test.setTimeout(240000)
  const base = await realpath(await mkdtemp(join(tmpdir(), 'ownership-proof-')))
  registerPostElectronShutdownCleanup(() => rm(base, { recursive: true, force: true }))
  const page = await electronApp.firstWindow({ timeout: 90000 })
  await page.waitForFunction(() => Boolean(window.api?.plugins))
  const tree = page.locator('[role="option"][data-worktree-id^="pilot::"]').first()
  await expect(tree).toBeVisible({ timeout: 60000 })
  const treeId = z.string().parse(await tree.getAttribute('data-worktree-id'))
  const root = treeId.slice('pilot::'.length)
  // A main panel opens in the active worktree.
  await tree.click()
  await page.mouse.move(0, 0)

  await linkPilot(page, (await buildIssuePilot(base, 'workstreams')).root)
  await approve(page, workstreams)
  const packed = await buildIssuePilot(base, 'ownership')
  await installPacked(page, packed.root, packed.build.hash)
  await approve(page, ownership)

  const call = (pluginKey: string, name: string, input: Record<string, unknown>) =>
    page.evaluate(
      ({ pluginKey, name, input, projectKey }) =>
        window.api.plugins.invokeCommand({
          pluginKey,
          commandId: 'tools.dispatch',
          args: { method: 'call', projectKey, name, input }
        }),
      { pluginKey, name, input, projectKey }
    )
  const workspaceId = `worktree:${treeId}`
  expect(
    await call(ownership, 'ownership_map_propose', { path: MAP_FILE, workspaceId })
  ).toMatchObject({ ok: true })

  await expect
    .poll(
      async () => {
        await electronApp.evaluate(({ BrowserWindow }, pluginKey) => {
          BrowserWindow.getAllWindows()[0]?.webContents.send('plugins:openPanel', {
            pluginKey,
            panelId: 'ownership'
          })
        }, ownership)
        return page.locator('iframe[title="Ownership"]').count()
      },
      { timeout: 30000 }
    )
    .toBe(1)
  const frame = page.frameLocator('iframe[title="Ownership"]')
  const region = (name: string) => frame.getByRole('region', { name, exact: true }).first()
  const press = (name: string) =>
    frame.getByRole('button', { name, exact: true }).dispatchEvent('click')
  const cdp = await page.context().newCDPSession(page)
  const capture = async (name: string) => {
    await expect(frame.locator('main')).not.toHaveAttribute('aria-busy', 'true')
    await frame.locator('main').evaluate(async () => {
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
    const directory = test.info().outputPath('appearance-screenshots')
    await mkdir(directory, { recursive: true })
    // a hidden window can still hold the previous frame, so the first capture is discarded.
    await cdp.send('Page.captureScreenshot', { format: 'png' })
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' })
    await writeFile(join(directory, `${name}.png`), Buffer.from(data, 'base64'))
  }
  try {
    await expect(region('Proposed map')).toContainText('pipelines.launch-receipt', {
      timeout: 30000
    })
    await capture('ownership-proposed-map')
    await press('Accept map')
    await expect(region('Domains')).toContainText('Accepted by', { timeout: 15000 })
    await expect(region('Automatic consultation')).toContainText('Off. No owner agent starts.')

    await put(root, RETRY_LOOP, 'while (!reply) launch(newOperationId())\n')
    expect(
      await call(ownership, 'ownership_plan', {
        workspaceId,
        title: 'Retry a lost launch',
        changes: [
          {
            id: 'retry',
            behavior: 'lost-launch-recovery',
            paths: [RETRY_LOOP],
            contracts: [],
            newMechanism: null
          }
        ]
      })
    ).toMatchObject({ ok: true })
    expect(await call(ownership, 'ownership_check', { workspaceId })).toMatchObject({
      ok: true,
      value: { phase: 'diff', unverified: null, held: false }
    })
    await press('Refresh')
    await expect(region('Changes')).toContainText('Needs an answer (advisory)')
    for (const theme of ['light', 'dark'] as const) {
      await page.evaluate((theme) => window.__store?.getState().updateSettings({ theme }), theme)
      await capture(`ownership-overview-${theme}`)
    }

    await press('Retry a lost launch')
    await expect(region('Pipelines')).toContainText('Adds a second version of an owned behavior')
    await expect(region('Pipelines')).toContainText('pipelines.launch-receipt')
    await region('Pipelines').getByLabel('Reason for an exception').fill('Trial for one release.')
    await press('Allow this version for Pipelines')
    await expect(region('Exceptions')).toContainText('Trial for one release.')
    await capture('ownership-change')

    await page.evaluate(
      (pluginKey) => window.api.plugins.setEnabled({ pluginKey, enabled: false }),
      ownership
    )
    await expect
      .poll(async () => (await listed(page, ownership))?.status, { timeout: 15000 })
      .toBe('disabled')
    expect(await call(workstreams, 'workstreams_list', {})).toMatchObject({ ok: true })
  } finally {
    const logs = await page.evaluate(
      (pluginKey) => window.api.plugins.getLogs({ pluginKey }),
      ownership
    )
    await test.info().attach('ownership-logs', {
      body: JSON.stringify(logs, null, 2),
      contentType: 'application/json'
    })
    await cdp.detach()
  }
})
