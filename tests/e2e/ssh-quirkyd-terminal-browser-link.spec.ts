import type { ElectronApplication, Page } from '@stablyai/playwright-test'
import { expect, test } from './helpers/quirky-app'
import { createRestartSession } from './helpers/quirky-restart'
import { closeRightDock, waitForSessionReady } from './helpers/store'
import {
  cleanupDockerSshHostTarget,
  DOCKER_SSH_HOST_REMOTE_REPO_PATH,
  startDockerSshHostTarget
} from './helpers/docker-ssh-host-target'
import { seedRelayEraProfile } from './helpers/quirkyd-upgrade-profile'
import {
  readSshRemoteOnlyRequests,
  SSH_REMOTE_ONLY_ORIGIN,
  SSH_REMOTE_ONLY_PORT,
  startSshRemoteOnlyBrowserFixture
} from './helpers/ssh-remote-only-browser-fixture'
import { convertAndRetain } from './helpers/quirkyd-convert-flow'
import {
  activateManagedWorkspace,
  expectPaneText,
  managedEnvironmentId,
  openTerminalTab,
  QUIRKYD_TEMPLATE,
  skipUnlessManagedDockerHost,
  typeInTerminal
} from './helpers/quirkyd-managed-workspace'

skipUnlessManagedDockerHost()

/** The link's centre on screen, or null while the grid still has to be refitted to its pane. */
function fittedTerminalLinkPoint(
  page: Page,
  tabId: string,
  link: string
): Promise<{ x: number; y: number } | null> {
  return page.evaluate(
    ({ tabId, link }) => {
      const pane = window.__paneManagers?.get(tabId)?.getActivePane?.()
      const screen = pane?.terminal.element?.querySelector<HTMLElement>('.xterm-screen')
      const cell = pane?.terminal.dimensions?.css.cell
      if (!pane || !screen || !cell?.width || !cell.height) {
        return null
      }
      const fit = pane.fitAddon.proposeDimensions()
      if (fit?.cols !== pane.terminal.cols || fit.rows !== pane.terminal.rows) {
        return null
      }
      const buffer = pane.terminal.buffer.active
      for (let row = pane.terminal.rows - 1; row >= 0; row -= 1) {
        const text = buffer.getLine(buffer.viewportY + row)?.translateToString(false) ?? ''
        const column = text.indexOf(link)
        if (column !== -1) {
          const rect = screen.getBoundingClientRect()
          return {
            x: rect.left + (column + link.length / 2) * cell.width,
            y: rect.top + (row + 0.5) * cell.height
          }
        }
      }
      return null
    },
    { tabId, link }
  )
}

async function terminalLinkPoint(
  page: Page,
  tabId: string,
  link: string
): Promise<{ x: number; y: number }> {
  let previous: { x: number; y: number } | null = null
  let settled: { x: number; y: number } | null = null
  // why: a browser split narrows the terminal a few frames later, which moves the link's row
  await expect
    .poll(
      async () => {
        const next = await fittedTerminalLinkPoint(page, tabId, link)
        settled = next && next.x === previous?.x && next.y === previous.y ? next : null
        previous = next
        return settled
      },
      { message: `terminal link ${link} never settled on screen` }
    )
    .not.toBeNull()
  return settled!
}

/** Prints origin+path as one link; split apart so the typed command never shows the whole URL. */
async function printLink(page: Page, tabId: string, origin: string, path: string): Promise<void> {
  // Why the blank row: a link opened beside the terminal narrows it, and a URL that exactly fills a
  // row would read the prompt below as its edge-wrapped continuation.
  await typeInTerminal(page, tabId, `printf '%s%s\\n\\n' '${origin}' '${path}'`)
  await expectPaneText(page, tabId, `${origin}${path}`)
}

function browserTabUrls(page: Page, worktreeId: string): Promise<string[]> {
  return page.evaluate(
    (id) => (window.__store?.getState().browserTabsByWorktree[id] ?? []).map((tab) => tab.url),
    worktreeId
  )
}

function browserTabIdForUrl(page: Page, worktreeId: string, url: string): Promise<string | null> {
  return page.evaluate(
    ({ id, url }) =>
      (window.__store?.getState().browserTabsByWorktree[id] ?? []).find((tab) => tab.url === url)
        ?.id ?? null,
    { id: worktreeId, url }
  )
}

/** The opened page must be the visible browser surface and render the host's response. */
async function expectRenderedLink(page: Page, worktreeId: string, url: string): Promise<void> {
  await expect.poll(() => browserTabIdForUrl(page, worktreeId, url)).not.toBeNull()
  const tabId = await browserTabIdForUrl(page, worktreeId, url)
  const webview = page.locator(`[data-browser-overlay-tab-id="${tabId}"] webview`)
  await expect(webview).toBeVisible({ timeout: 30_000 })
  await expect
    .poll(
      () =>
        webview.evaluate(async (guest: Electron.WebviewTag) => {
          try {
            return await guest.executeJavaScript('document.querySelector("#marker")?.textContent')
          } catch {
            return null
          }
        }),
      { timeout: 60_000, message: 'the opened page never rendered the host response' }
    )
    .toMatch(/^cookie:/)
}

test('a managed SSH terminal link opens in the Quirky Browser through the SSH host', async (// oxlint-disable-next-line no-empty-pattern -- Owns app launch.
{}, testInfo) => {
  test.setTimeout(5 * 60_000)
  const target = startDockerSshHostTarget(testInfo)
  const session = createRestartSession(testInfo, {
    QUIRKY_QUIRKYD_TEMPLATE_PATH: QUIRKYD_TEMPLATE!
  })
  let app: ElectronApplication | null = null
  try {
    startSshRemoteOnlyBrowserFixture(target)
    // The first launch only creates the profile the SSH host is saved into.
    const first = await session.launch()
    app = first.app
    await waitForSessionReady(first.page)
    await session.close(first.app)
    app = null
    const seeded = seedRelayEraProfile(
      session.userDataDir,
      {
        label: `quirkyd terminal link E2E ${Date.now()}`,
        host: target.host,
        port: target.port,
        username: 'root',
        identityFile: target.identityFile,
        identitiesOnly: true,
        relayGracePeriodSeconds: 1
      },
      { repoPath: DOCKER_SSH_HOST_REMOTE_REPO_PATH, folderPath: '/tmp' }
    )
    const launched = await session.launch()
    app = launched.app
    const page = launched.page
    await waitForSessionReady(page)
    await convertAndRetain(page, session.userDataDir, seeded)
    const environmentId = await managedEnvironmentId(page, seeded.targetId)
    await activateManagedWorkspace(page, seeded.worktreeId, environmentId)
    await page.evaluate(() =>
      window.__store?.getState().updateSettings({
        openLinksInApp: true,
        terminalLinkClickBehavior: 'actions'
      })
    )
    const tabId = await openTerminalTab(page, seeded.worktreeId)

    // The link action popover offers the Quirky Browser for a managed server's pane.
    // the docked panel would leave the split terminal too narrow for the link to fit one row
    await closeRightDock(page)
    const popoverUrl = `${SSH_REMOTE_ONLY_ORIGIN}/echo/popover`
    await printLink(page, tabId, SSH_REMOTE_ONLY_ORIGIN, '/echo/popover')
    const popoverPoint = await terminalLinkPoint(page, tabId, popoverUrl)
    await page.mouse.move(popoverPoint.x, popoverPoint.y)
    await page.mouse.click(popoverPoint.x, popoverPoint.y)
    const popover = page.locator('[data-terminal-link-action-popover]')
    await expect(popover).toBeVisible()
    await expect(popover.getByRole('button').filter({ hasText: 'System Browser' })).toBeVisible()
    const quirkyBrowser = popover.getByRole('button').filter({ hasText: 'Quirky Browser' })
    await expect(quirkyBrowser).toBeVisible()
    await page.screenshot({ path: testInfo.outputPath('managed-terminal-link-popover.png') })
    await quirkyBrowser.click()
    await expect
      .poll(() => browserTabUrls(page, seeded.worktreeId), { timeout: 30_000 })
      .toContain(popoverUrl)
    // Only the SSH host resolves this origin, so the request proves the page egressed there.
    await expect
      .poll(() => readSshRemoteOnlyRequests(target).map((request) => request.path), {
        timeout: 60_000,
        message: 'the Quirky Browser page never reached the SSH host'
      })
      .toContain('/echo/popover')
    await expectRenderedLink(page, seeded.worktreeId, popoverUrl)

    // Cmd/Ctrl-click opens a remote localhost dev-server URL straight into the Quirky Browser.
    const modifierUrl = `http://localhost:${SSH_REMOTE_ONLY_PORT}/echo/modifier`
    await printLink(page, tabId, `http://localhost:${SSH_REMOTE_ONLY_PORT}`, '/echo/modifier')
    const modifierPoint = await terminalLinkPoint(page, tabId, modifierUrl)
    await page.mouse.move(modifierPoint.x, modifierPoint.y)
    await page.keyboard.down('ControlOrMeta')
    await page.mouse.click(modifierPoint.x, modifierPoint.y)
    await page.keyboard.up('ControlOrMeta')
    await expect
      .poll(() => browserTabUrls(page, seeded.worktreeId), { timeout: 30_000 })
      .toContain(modifierUrl)
    await expect
      .poll(() => readSshRemoteOnlyRequests(target).map((request) => request.path), {
        timeout: 60_000,
        message: 'the Cmd/Ctrl-clicked localhost link never reached the SSH host'
      })
      .toContain('/echo/modifier')
    await expectRenderedLink(page, seeded.worktreeId, modifierUrl)
    await page.screenshot({ path: testInfo.outputPath('managed-terminal-link-opened.png') })
  } finally {
    try {
      if (app) {
        await session.close(app)
      }
      await session.dispose()
    } finally {
      cleanupDockerSshHostTarget(target)
    }
  }
})
