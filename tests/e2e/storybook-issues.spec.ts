import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { runProcess } from '@quirky/process-host'
import { _electron as electron, expect, test } from '@stablyai/playwright-test'
import { capture } from './helpers/plugin-agent-chat-steps'
import { resolveElectronExecutable } from './helpers/daemon-generation-runtime-fixture'
import { getElectronIsolatedKeychainArgs } from './helpers/electron-launch-args'
import { createElectronHomeIsolation } from './helpers/electron-home-isolation'
import { closeElectronAppForE2E } from './helpers/electron-process-shutdown'
import { reserveLocalPort } from './helpers/reserve-local-port'

const panelSelector = 'iframe[title="Issues"]'
const issueTitle = 'Keep the selected issue visible after refresh'
const issueRow = /QRK-1\b.*Keep the selected issue visible after refresh/
const emptyMessage = 'No issues here. Change filters or file a new issue.'

test('renders and exercises the sandboxed Issues stories', async ({ request }, testInfo) => {
  const { port, release } = await reserveLocalPort()
  await release()
  const origin = `http://127.0.0.1:${port}`
  const stop = new AbortController()
  const server = runProcess(
    {
      program: path.resolve('node_modules', '.bin', 'storybook'),
      args: [
        'dev',
        '--config-dir',
        'config/storybook',
        '--host',
        '127.0.0.1',
        '--port',
        String(port),
        '--no-open'
      ],
      env: { ...process.env, STORYBOOK_DISABLE_TELEMETRY: '1' },
      timeoutMs: null,
      signal: stop.signal,
      terminationBarrier: true
    },
    'tail'
  ).then(({ stdout, stderr }) => `${stdout}\n${stderr}`, String)

  try {
    await expect
      .poll(
        async () => {
          try {
            return (await request.get(`${origin}/index.json`, { timeout: 1_000 })).status()
          } catch {
            return 0
          }
        },
        { message: 'Storybook serves its story index', timeout: 60_000 }
      )
      .toBe(200)

    const profile = await mkdtemp(path.join(os.tmpdir(), 'quirky-storybook-e2e-'))
    try {
      const entry = path.join(profile, 'main.cjs')
      // Use Electron's bundled Chromium without starting Quirky or opening a visible window.
      await writeFile(
        entry,
        `
        const { app, BrowserWindow } = require('electron')
        app.setPath('userData', __dirname)
        app.disableHardwareAcceleration()
        app.whenReady().then(() => {
          const window = new BrowserWindow({
            width: 1280, height: 900, useContentSize: true, show: false,
            // Hidden renderers must keep painting for CDP screenshots and Playwright actions.
            webPreferences: { backgroundThrottling: false }
          })
          return window.loadURL('about:blank')
        })
      `
      )
      const { env } = createElectronHomeIsolation({
        inheritedEnv: process.env,
        launchEnv: {},
        extraEnv: {},
        userDataDir: profile
      })
      delete env.ELECTRON_RUN_AS_NODE
      const browser = await electron.launch({
        executablePath: resolveElectronExecutable(process.cwd()),
        args: [...getElectronIsolatedKeychainArgs(), entry],
        env
      })
      try {
        const page = await browser.firstWindow()
        await page.setViewportSize({ width: 1280, height: 900 })
        await page.goto(`${origin}/?path=/story/plugins-issues--list`)
        const preview = page.frameLocator('#storybook-preview-iframe')
        await expect(preview.locator(panelSelector)).toHaveAttribute('sandbox', 'allow-scripts')
        const list = preview.frameLocator(panelSelector)
        const row = list.getByRole('button', { name: issueRow })
        await expect(list.getByRole('button', { name: 'List', exact: true })).toHaveAttribute(
          'aria-pressed',
          'true'
        )
        await expect(row).toBeVisible({ timeout: 30_000 })
        await capture(page, testInfo, 'storybook-issues-list')

        await row.click()
        const selected = list.getByRole('heading', { level: 1, name: issueRow })
        await expect(selected).toBeVisible()
        await expect(selected.getByRole('button', { name: issueTitle, exact: true })).toBeVisible()
        await list.getByRole('button', { name: 'Back to issues' }).click()

        await list.getByRole('button', { name: 'Board', exact: true }).click()
        const card = list.getByRole('article', { name: 'QRK-1', exact: true })
        await expect(card).toBeVisible()
        await list.getByRole('searchbox', { name: 'Search', exact: true }).fill('no-matching-issue')
        await list.getByRole('button', { name: 'Apply', exact: true }).click()
        await expect(card).toHaveCount(0)
        await list.getByRole('button', { name: 'Clear', exact: true }).click()
        await expect(card).toBeVisible()

        async function openStory(
          story: 'board' | 'detail' | 'empty' | 'new-issue' | 'list' | 'triage',
          theme = 'dark'
        ) {
          await page.goto(
            `${origin}/iframe.html?id=plugins-issues--${story}&viewMode=story&globals=theme:${theme}`
          )
          await expect(page.locator(panelSelector)).toHaveAttribute('sandbox', 'allow-scripts')
          return page.frameLocator(panelSelector)
        }

        const board = await openStory('board')
        await expect(board.getByRole('article', { name: 'QRK-1', exact: true })).toBeVisible()
        await capture(page, testInfo, 'storybook-issues-board')
        await board.getByRole('combobox', { name: 'Move QRK-1', exact: true }).selectOption('done')
        await expect(
          board.locator('[data-status="done"]').getByRole('article', { name: 'QRK-1' })
        ).toBeVisible()

        const detail = await openStory('detail')
        await expect(detail.getByRole('heading', { level: 1, name: issueRow })).toBeVisible()
        await capture(page, testInfo, 'storybook-issues-detail')
        await expect(detail.getByRole('button', { name: 'Mark done' })).toBeVisible()

        const triage = await openStory('triage', 'light')
        await expect(triage.getByRole('heading', { name: 'Needs triage' })).toBeVisible()
        await expect(triage.locator('html')).toHaveClass('light')
        await capture(page, testInfo, 'storybook-issues-triage')

        const empty = await openStory('empty')
        await expect(empty.getByText(emptyMessage, { exact: true })).toBeVisible()
        await expect(empty.getByRole('button', { name: issueRow })).toHaveCount(0)
        await capture(page, testInfo, 'storybook-issues-empty')

        const create = await openStory('new-issue')
        await expect(
          create.getByRole('heading', { level: 1, name: 'New issue', exact: true })
        ).toBeVisible()
        await expect(create.getByRole('textbox', { name: 'Title', exact: true })).toBeEditable()
        await capture(page, testInfo, 'storybook-issues-new-issue')
        const draftTitle = 'Restore scroll position in the file browser'
        await create.getByRole('textbox', { name: 'Title', exact: true }).fill(draftTitle)
        await create.getByRole('button', { name: 'File issue' }).click()
        await expect(create.getByRole('heading', { name: new RegExp(draftTitle) })).toBeVisible()

        const restored = await openStory('list')
        await expect(restored.getByRole('button', { name: issueRow })).toBeVisible()
        await expect(restored.getByText(draftTitle)).toHaveCount(0)
      } finally {
        await closeElectronAppForE2E(browser)
      }
    } finally {
      await rm(profile, { recursive: true, force: true })
    }
  } catch (error) {
    stop.abort()
    await testInfo.attach('storybook-server', { body: await server, contentType: 'text/plain' })
    throw error
  } finally {
    stop.abort()
    await server
  }
})
