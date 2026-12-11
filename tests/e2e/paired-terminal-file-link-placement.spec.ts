import { rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { expect, test } from './helpers/quirky-app'
import {
  createRuntimeDesktopPairingOffer,
  launchPairedElectronClient
} from './helpers/paired-electron-client'
import { ensureTerminalVisible, waitForActiveWorktree, waitForSessionReady } from './helpers/store'
import {
  execInTerminal,
  waitForActivePanePtyId,
  waitForActiveTerminalManager,
  waitForTerminalOutput
} from './helpers/terminal'

const FILE = 'qrk365-paired-link.txt'
const CONTENT = 'scratch fixture\nexact paired editor target\n'

test('opens the linked sibling text in the clicked paired workspace without revealing a window', async ({
  quirkyPage,
  testRepoPath
}, testInfo) => {
  test.setTimeout(180_000)
  await waitForSessionReady(quirkyPage)
  const clicked = await waitForActiveWorktree(quirkyPage)
  const worktrees = await quirkyPage.evaluate(() => window.__store?.getState().allWorktrees() ?? [])
  const source = worktrees.find(
    (worktree) => worktree.id === clicked && worktree.path === testRepoPath
  )
  const sibling = worktrees.find(
    (worktree) => worktree.repoId === source?.repoId && worktree.id !== clicked
  )
  if (
    !sibling ||
    dirname(sibling.path) !== dirname(testRepoPath) ||
    !basename(sibling.path).startsWith('quirky-e2e-worktree-')
  ) {
    throw new Error('Expected the sibling of the disposable seeded worktree')
  }
  const filePath = join(sibling.path, FILE)
  await writeFile(filePath, CONTENT, { flag: 'wx' })
  try {
    await ensureTerminalVisible(quirkyPage)
    await waitForActiveTerminalManager(quirkyPage)
    const terminal = await waitForActivePanePtyId(quirkyPage)
    await execInTerminal(
      quirkyPage,
      terminal,
      `printf '%s\\n' ${JSON.stringify(`${filePath}:2:3`)}`
    )
    await waitForTerminalOutput(quirkyPage, `${FILE}:2:3`)
    const offer = await createRuntimeDesktopPairingOffer(quirkyPage)
    const client = await launchPairedElectronClient(offer, testInfo, 'Paired terminal file link')
    try {
      const { page, environmentId } = client
      await expect
        .poll(
          () =>
            page.evaluate(
              (id) =>
                window.__store
                  ?.getState()
                  .allWorktrees()
                  .some((worktree) => worktree.id === id),
              clicked
            ),
          { timeout: 45_000 }
        )
        .toBe(true)
      await page.evaluate(
        async ({ clicked, environmentId }) => {
          const state = window.__store?.getState()
          state?.setActiveWorktree(clicked, `runtime:${environmentId}`)
          await state?.updateSettings({ terminalLinkActionPopoverEnabled: true })
        },
        { clicked, environmentId }
      )
      await ensureTerminalVisible(page, 30_000)
      await waitForActiveTerminalManager(page, 30_000)
      expect(await waitForActivePanePtyId(page, 30_000)).toMatch(
        new RegExp(`^remote:${environmentId}@@`)
      )
      await waitForTerminalOutput(page, `${FILE}:2:3`, 30_000)

      const point = await page.evaluate((printed) => {
        const state = window.__store?.getState()
        const tabId = state?.activeTabId
        const manager = tabId ? window.__paneManagers?.get(tabId) : null
        const pane = manager?.getActivePane?.() ?? manager?.getPanes?.()[0]
        const terminal = pane?.terminal
        const screen = terminal?.element?.querySelector<HTMLElement>('.xterm-screen')
        const cell = terminal?.dimensions?.css.cell
        if (!terminal || !screen || !cell?.width || !cell.height) {
          throw new Error('Paired terminal surface unavailable')
        }
        const buffer = terminal.buffer.active
        const rect = screen.getBoundingClientRect()
        const cells = Array.from({ length: terminal.rows }, (_, row) =>
          (buffer.getLine(buffer.viewportY + row)?.translateToString(false) ?? '').padEnd(
            terminal.cols
          )
        ).join('')
        const start = cells.lastIndexOf(printed)
        if (start === -1) {
          throw new Error('Printed fixture link not in the terminal viewport')
        }
        const middle = start + Math.floor(printed.length / 2)
        return {
          x: rect.left + ((middle % terminal.cols) + 0.5) * cell.width,
          y: rect.top + (Math.floor(middle / terminal.cols) + 0.5) * cell.height
        }
      }, `${filePath}:2:3`)
      await page.mouse.move(point.x, point.y)
      await expect(page.locator('.xterm-hover')).toHaveCount(1)
      await page.mouse.click(point.x, point.y)
      const popover = page.locator('[data-terminal-link-action-popover]')
      await expect(popover.locator('[data-terminal-link-destination]')).toHaveText(filePath)
      await popover.getByRole('button', { name: /^Open file\b/i }).click()
      await expect
        .poll(
          () =>
            page.evaluate((path) => {
              const state = window.__store?.getState()
              return {
                activeWorkspace: state?.activeWorktreeId,
                files: state?.openFiles
                  .filter((file) => file.filePath === path)
                  .map((file) => ({
                    worktreeId: file.worktreeId,
                    environmentId: file.runtimeEnvironmentId,
                    hasGrant: Boolean(file.terminalArtifactGrantId)
                  }))
              }
            }, filePath),
          { timeout: 25_000 }
        )
        .toEqual({
          activeWorkspace: clicked,
          files: [{ worktreeId: clicked, environmentId, hasGrant: true }]
        })
      await expect(page.locator('.monaco-editor .view-lines')).toContainText(
        'exact paired editor target'
      )
      const cdp = await page.context().newCDPSession(page)
      try {
        const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' })
        await writeFile(
          testInfo.outputPath('paired-terminal-file-link.png'),
          Buffer.from(data, 'base64')
        )
      } finally {
        await cdp.detach()
      }
      const windowState = await client.app.evaluate(({ BrowserWindow }, url) => {
        const viewer = BrowserWindow.getAllWindows().find(
          (window) => window.webContents.getURL() === url
        )
        return viewer ? { visible: viewer.isVisible(), focused: viewer.isFocused() } : null
      }, page.url())
      expect(windowState).toEqual({ visible: false, focused: false })
    } finally {
      await client.dispose()
    }
  } finally {
    await rm(filePath)
  }
})
