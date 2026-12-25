import type { ElectronApplication, FrameLocator, Page, TestInfo } from '@stablyai/playwright-test'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { delimiter, dirname, join, resolve } from 'node:path'
import { profileDataDirectory } from '../../src/main/plugins/plugin-project-scopes'
import { getQuirkyProfileDirectory } from '../../src/main/quirky-profiles/profile-storage-paths'
import { DEFAULT_LOCAL_QUIRKY_PROFILE_ID } from '../../src/shared/quirky-profiles'
import { runCompiledQuirkyCli } from './helpers/compiled-quirky-cli'
import { buildFakeAgentCommandOverride } from './helpers/fake-agent-command-override'
import { paintHiddenWindow } from './helpers/hidden-window-paint'
import { chatComposer, chatSendButton, chatStopButton, chatView } from './helpers/native-chat-view'
import {
  acceptInput,
  approve,
  capturePanel,
  openResources,
  press,
  project,
  recordFinder,
  resources,
  resourcesSession,
  runFromPalette,
  savedIn,
  seedProfile,
  showScope,
  tracker,
  withRepository
} from './helpers/project-resources-profile'
import { expect } from './helpers/quirky-app'
import { ensureTerminalVisible, waitForActiveWorktree, waitForSessionReady } from './helpers/store'
import { createChatOnHost, test, type ClaudeStub } from './helpers/structured-claude-stub'
import { execInTerminal, waitForActivePanePtyId } from './helpers/terminal'

const present = [resources, tracker].every((key) =>
  existsSync(resolve('plugins', key.slice('quirky.'.length), 'quirky-plugin.json'))
)
test.skip(!present, 'Requires both first-party plugin packages')

const saveTo = 'Save to Project Resources'
const nameField = '#review [name="title"]'
const projectField = '#review [name="project"]'
const profileDirectory = (userDataDir: string) =>
  getQuirkyProfileDirectory(DEFAULT_LOCAL_QUIRKY_PROFILE_ID, userDataDir)

const reviewFrame = (page: Page) => page.frameLocator('iframe[title="Project Resources"]')

async function reviewOf(page: Page, title: string): Promise<FrameLocator> {
  const frame = reviewFrame(page)
  await expect(frame.locator(nameField)).toHaveValue(title, { timeout: 30_000 })
  await expect(frame.locator(projectField)).toHaveValue(project)
  await expect(frame.locator('#review [name="visibility"]')).toHaveValue('people')
  return frame
}

const reviewClosed = (page: Page) =>
  expect(page.locator('iframe[title="Project Resources"]')).toHaveCount(0)

async function saveAndClose(page: Page, frame: FrameLocator, outcome: string) {
  await press(frame, 'Save')
  await expect(frame.locator('#review [role="status"]')).toHaveText(outcome)
  await press(frame, 'Close')
  await reviewClosed(page)
}

/** Selects the whole line that says `text`, then opens the pane's menu on it. */
async function openMenuOnLine(page: Page, text: string) {
  const select = () =>
    page.evaluate((wanted) => {
      const state = window.__store!.getState()
      const { terminal } = window.__paneManagers!.get(state.activeTabId!)!.getActivePane()!
      const { active } = terminal.buffer
      for (let line = active.length - 1; line >= 0; line -= 1) {
        if (active.getLine(line)?.translateToString(true) === wanted) {
          terminal.select(0, line, wanted.length)
          return { middle: line - active.viewportY + 0.5, rows: terminal.rows }
        }
      }
      return null
    }, text)
  await expect.poll(select).not.toBeNull()
  const row = await select()
  const screen = page.locator('.xterm-screen:visible').first()
  const box = await screen.boundingBox()
  if (!box || !row) {
    throw new Error('The terminal is not on screen')
  }
  await screen.click({
    button: 'right',
    position: { x: 24, y: (box.height / row.rows) * row.middle }
  })
}

async function storedBytes(userDataDir: string): Promise<string> {
  const directory = profileDataDirectory(profileDirectory(userDataDir), resources)
  const files = await readdir(directory)
  const contents = await Promise.all(files.map((name) => readFile(join(directory, name), 'latin1')))
  return contents.join('\n')
}

const secret = 'cookie-a81f3c'
const history = 'unselected-line-77b2'
const chosenLine = 'Error: the cart total is wrong'

async function pageSite() {
  const server = createServer((_request, response) => {
    response.setHeader('Content-Type', 'text/html')
    response.setHeader('Set-Cookie', `session=${secret}`)
    response.end('<!doctype html><title>Release plan</title><main>Plan</main>')
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') {
    throw new Error('Fixture site did not bind')
  }
  return {
    url: `http://127.0.0.1:${address.port}/plan`,
    close: () => {
      server.closeAllConnections()
      server.close()
    }
  }
}

async function openPageMenu(app: ElectronApplication, page: Page, worktreeId: string, url: string) {
  await page.evaluate(
    ({ worktreeId, url }) => {
      window.__store!.getState().createBrowserTab(worktreeId, url, {
        activate: true,
        browserPageId: 'capture-fixture'
      })
    },
    { worktreeId, url }
  )
  await expect
    .poll(() =>
      app.evaluate(
        ({ webContents }, target) =>
          webContents
            .getAllWebContents()
            .some(
              (item) =>
                item.getType() === 'webview' &&
                item.getURL() === target &&
                item.getTitle() === 'Release plan'
            ),
        url
      )
    )
    .toBe(true)
  return async () => {
    const item = page
      .getByTestId('browser-context-menu')
      .getByRole('menuitem', { name: saveTo, exact: true })
    await expect
      .poll(async () => {
        if (!(await item.isVisible())) {
          await paintHiddenWindow(page)
          await page
            .locator('webview:visible')
            .click({ button: 'right', position: { x: 80, y: 160 } })
          // The open menu covers the page, so a second click before it shows would never land.
          await item.waitFor({ timeout: 2_000 }).catch(() => undefined)
        }
        return item.isVisible()
      })
      .toBe(true)
    await item.click()
  }
}

async function startChat(page: Page, worktreeId: string, stub: ClaudeStub) {
  await page.evaluate(async (command) => {
    await window.__store!.getState().updateSettings({
      defaultTuiAgent: 'claude',
      agentCmdOverrides: { claude: command }
    })
  }, buildFakeAgentCommandOverride(stub.command))
  const sessionId = await createChatOnHost(page, worktreeId)
  const readTabId = () =>
    page.evaluate(
      ({ worktreeId, sessionId }) =>
        window
          .__store!.getState()
          .unifiedTabsByWorktree[worktreeId]?.find((tab) => tab.entityId === sessionId)?.id,
      { worktreeId, sessionId }
    )
  await expect.poll(readTabId, { timeout: 30_000 }).toBeTruthy()
  await page.locator(`[data-testid="sortable-tab"][data-tab-id="${await readTabId()}"]`).click()
  const chat = chatView(page)
  await chatComposer(chat).click()
  await page.keyboard.type('Check the cart')
  await chatSendButton(chat).click()
  await expect(chat.getByText('Stub reply.')).toBeVisible({ timeout: 30_000 })
  await expect(chatStopButton(chat)).toHaveCount(0)
}

async function relaunch(session: ReturnType<typeof resourcesSession>, app: ElectronApplication) {
  await session.close(app)
  const next = await session.launch()
  await waitForSessionReady(next.page)
  await waitForActiveWorktree(next.page)
  return next
}

/** Saves a page, a terminal line and a reply, each from where it is shown. */
async function saveFromWorkspace(
  testInfo: TestInfo,
  stub: ClaudeStub,
  base: string,
  repository: string
) {
  const session = resourcesSession(testInfo, {
    PATH: [dirname(stub.command), '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(delimiter)
  })
  const site = await pageSite()
  let logs = ''
  let running: Awaited<ReturnType<typeof session.launch>> | undefined
  try {
    await seedProfile(session.userDataDir, base, repository)
    running = await session.launch({ onStderr: (chunk) => (logs += chunk) })
    const { app, page } = running
    await waitForSessionReady(page)
    const worktreeId = await waitForActiveWorktree(page)
    await approve(page)

    await ensureTerminalVisible(page)
    const ptyId = await waitForActivePanePtyId(page)
    await execInTerminal(page, ptyId, `printf '${history}\\n\\033[31m${chosenLine}\\033[0m\\n'`)
    await openMenuOnLine(page, chosenLine)
    await page.getByRole('menuitem', { name: saveTo, exact: true }).click()
    let frame = await reviewOf(page, 'Terminal output')
    await expect(frame.locator('#review .snippet')).toHaveText(chosenLine)
    await press(frame, 'Cancel')
    await reviewClosed(page)
    expect(await savedIn(page, project)).toEqual([])

    await openMenuOnLine(page, chosenLine)
    await page.getByRole('menuitem', { name: saveTo, exact: true }).click()
    frame = await reviewOf(page, 'Terminal output')
    await press(frame, 'Save')
    await expect(frame.locator('#review [role="alert"]')).toHaveText(
      'Tick the box to save a copy of this text.'
    )
    const keep = frame.getByLabel('Keep a copy of this text')
    await keep.dispatchEvent('click')
    await expect(keep).toBeChecked()
    await frame.locator(nameField).fill('Cart failure')
    await frame.locator('#review [name="purpose"]').fill('Shows the wrong total')
    await capturePanel(page, frame, 'project-resources-capture-terminal')
    await saveAndClose(page, frame, 'Saved.')

    const savePage = await openPageMenu(app, page, worktreeId, site.url)
    await savePage()
    frame = await reviewOf(page, 'Release plan')
    await capturePanel(page, frame, 'project-resources-capture-page')
    await saveAndClose(page, frame, 'Saved.')
    await savePage()
    frame = await reviewOf(page, 'Release plan')
    await saveAndClose(page, frame, 'Already saved as “Release plan”. Nothing was changed.')

    await startChat(page, worktreeId, stub)
    const reply = chatView(page)
      .getByText('Stub reply.')
      .locator('xpath=ancestor::*[@data-chat-reply-item][1]')
    await reply.hover()
    await reply.getByRole('button', { name: saveTo, exact: true }).click()
    frame = reviewFrame(page)
    await expect(frame.locator('#review .snippet')).toHaveText('Stub reply.', { timeout: 30_000 })
    await expect(frame.getByLabel('Keep a copy of this text')).not.toBeChecked()
    await frame.locator(nameField).fill('Cart answer')
    await capturePanel(page, frame, 'project-resources-capture-chat')
    await saveAndClose(page, frame, 'Saved.')

    const saved = await savedIn(page, project)
    expect(saved.map(({ user, source }) => [user.label ?? source.name, source.kind])).toEqual([
      ['Cart answer', 'chat'],
      ['Release plan', 'link'],
      ['Cart failure', 'snippet']
    ])

    running = undefined
    running = await relaunch(session, app)
    frame = await openResources(running.page)
    await showScope(frame, project)
    expect(await savedIn(running.page, project)).toEqual(saved)
    await expect(frame.locator('.snippet')).toHaveText([chosenLine])
    await capturePanel(running.page, frame, 'project-resources-captured-list')
    await expect(chatView(running.page).getByText('Stub reply.')).toBeHidden()
    await press(frame, 'Open Cart answer')
    await expect(chatView(running.page).getByText('Stub reply.')).toBeVisible({ timeout: 30_000 })

    await session.close(running.app)
    running = undefined
    const stored = await storedBytes(session.userDataDir)
    expect(stored).toContain(chosenLine)
    for (const unselected of [history, secret, 'Stub reply.', '\u001b[31m']) {
      expect(stored).not.toContain(unselected)
    }
    for (const text of [chosenLine, 'Stub reply.', secret]) {
      expect(logs).not.toContain(text)
    }
  } finally {
    site.close()
    await session.dispose(running?.app)
  }
}

/** Saves an issue and an artifact, and saves nothing once either has gone away. */
async function saveRecords(testInfo: TestInfo, base: string, repository: string) {
  const session = resourcesSession(testInfo)
  const artifacts = join(profileDirectory(session.userDataDir), 'artifacts')
  let running: Awaited<ReturnType<typeof session.launch>> | undefined
  try {
    await seedProfile(session.userDataDir, base, repository)
    await mkdir(artifacts, { recursive: true, mode: 0o700 })
    await writeFile(join(artifacts, 'old.md'), 'old findings')
    await writeFile(join(artifacts, 'findings.md'), 'findings')
    running = await session.launch()
    const { app, page } = running
    await waitForSessionReady(page)
    await waitForActiveWorktree(page)
    await approve(page)

    const offerArtifact = async (name: string) => {
      // Opening the page again reads the folder again and clears what was selected.
      await page.evaluate(() => window.__store!.getState().setActiveView('terminal'))
      await expect(page.getByRole('checkbox', { name: /^Select / })).toHaveCount(0)
      await page.evaluate(() => window.__store!.getState().setActiveView('artifacts'))
      await page.getByRole('checkbox', { name: `Select ${name}`, exact: true }).click()
      await page.getByRole('button', { name: saveTo, exact: true }).click()
      const review = reviewFrame(page)
      await expect(review.locator(nameField)).toHaveValue(name, {
        timeout: 30_000
      })
      await review.locator(projectField).selectOption(project)
      return review
    }
    let frame = await offerArtifact('old.md')
    await rm(join(artifacts, 'old.md'))
    await press(frame, 'Save')
    await expect(frame.locator('#review [role="alert"]')).toContainText("This isn't there any more")
    expect(await savedIn(page, project)).toEqual([])
    await press(frame, 'Cancel')
    await reviewClosed(page)
    frame = await offerArtifact('findings.md')
    await capturePanel(page, frame, 'project-resources-capture-artifact')
    await saveAndClose(page, frame, 'Saved.')

    const filed = await runCompiledQuirkyCli(session.userDataDir, [
      'plugin',
      'call',
      tracker,
      'create',
      '--project',
      project,
      '--input',
      JSON.stringify({ kind: 'bug', title: 'Cart total is wrong' }),
      '--json'
    ])
    expect(filed.json, filed.stderr).toMatchObject({ ok: true })
    const openIssue = async () => {
      await runFromPalette(page, 'Open Issues', `plugin-panel:plugin:${tracker}/tracker`)
      const issues = page.frameLocator('iframe[title="Issues"]')
      await expect(issues.locator('main')).not.toHaveAttribute('aria-busy', 'true')
      await issues.locator('#scope').selectOption(project)
      const row = issues.getByRole('button', { name: /Cart total is wrong/ })
      await expect(row).toBeVisible({ timeout: 30_000 })
      await row.dispatchEvent('click')
      const button = issues.getByRole('button', { name: saveTo, exact: true })
      await expect(button).toBeVisible()
      await acceptInput(page, button)
      return button
    }
    const saveIssue = await openIssue()
    // Only a real key press or click may offer a record.
    await saveIssue.press('Enter')
    frame = await reviewOf(page, 'Cart total is wrong')
    const setIssues = (enabled: boolean) =>
      page.evaluate((input) => window.api.plugins.setEnabled(input), {
        pluginKey: tracker,
        enabled
      })
    await setIssues(false)
    await press(frame, 'Save')
    await expect(frame.locator('#review [role="alert"]')).toContainText("didn't answer")
    await expect(frame.locator(nameField)).toHaveValue('Cart total is wrong')
    await capturePanel(page, frame, 'project-resources-capture-provider-off')
    await press(frame, 'Cancel')
    await reviewClosed(page)
    expect((await savedIn(page, project)).map(({ source }) => source.kind)).toEqual(['artifact'])

    await setIssues(true)
    await (await openIssue()).press('Enter')
    frame = await reviewOf(page, 'Cart total is wrong')
    await capturePanel(page, frame, 'project-resources-capture-issue')
    await saveAndClose(page, frame, 'Saved.')
    const saved = await savedIn(page, project)
    expect(saved.map(({ source }) => source.kind)).toEqual(['record', 'artifact'])

    running = undefined
    running = await relaunch(session, app)
    const next = running.page
    const finder = await recordFinder(running.app)
    frame = await openResources(next)
    await showScope(frame, project)
    expect(await savedIn(next, project)).toEqual(saved)
    await press(frame, 'Show findings.md in Finder')
    await expect.poll(async () => (await finder.jsonValue()).length).toBe(1)
    await press(frame, 'Open Cart total is wrong')
    const issues = next.frameLocator('iframe[title="Issues"]')
    await expect(issues.getByRole('heading', { level: 1 })).toContainText('Cart total is wrong', {
      timeout: 30_000
    })
  } finally {
    await session.dispose(running?.app)
  }
}

test('saves a terminal line, a page and a reply only after a review, and leads back to them', async ({
  claudeStub
}) => {
  test.setTimeout(300_000)
  await withRepository((base, repository) =>
    saveFromWorkspace(test.info(), claudeStub, base, repository)
  )
})

test('saves an artifact and an issue, and nothing when its source or plugin goes away', async () => {
  test.setTimeout(300_000)
  await withRepository((base, repository) => saveRecords(test.info(), base, repository))
})
