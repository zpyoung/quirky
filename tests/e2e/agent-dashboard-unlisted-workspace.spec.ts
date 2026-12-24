import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { expect, test } from './helpers/quirky-app'
import { waitForActiveWorktree, waitForSessionReady } from './helpers/store'

const REPO_ID = 'e30a1185-d479-4565-bd12-82c1ef8edb7d'
const REVIEW_PATH =
  '/Users/zpyoung/.workday-copy/home/quirky/workspaces/workday-runewright/run-time'
const WORKTREE_ID = `${REPO_ID}::${REVIEW_PATH}`
const PROMPT =
  'Runewright #43 shows how long a run lasted. I started that one myself. Have a Codex review it, then merge it when the mac checks are green.'
const TITLE = 'Review flaky run-time test'

test('finds the working Runewright reviewer even though its worktree is not in the sidebar', async ({
  quirkyPage: page
}, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  await waitForSessionReady(page)
  const mainWorktreeId = await waitForActiveWorktree(page)
  await page.evaluate((mainWorktreeId) => {
    const store = window.__store
    const state = store?.getState()
    if (!store || !state?.settings) {
      throw new Error('Quirky store and settings are unavailable')
    }
    const leafId = '00000000-0000-4000-8000-000000000149'
    const tab = state.createTab(mainWorktreeId, undefined, undefined, {
      activate: false,
      initialLeafId: leafId
    })
    state.setTabCustomTitle(tab.id, 'Game over run duration')
    state.setAgentStatus(
      `${tab.id}:${leafId}`,
      {
        state: 'done',
        prompt: 'This Mac is busy, so those browser tests time out.',
        lastAssistantMessage:
          "I opened the pull request and haven't merged it: https://github.com/zpyoung/workday-runewright/pull/43 The work is on branch zpyoung/run-time.",
        agentType: 'claude'
      },
      'Claude',
      { updatedAt: Date.now(), stateStartedAt: Date.now() },
      { tabId: tab.id, worktreeId: mainWorktreeId }
    )
    store.setState({
      agentDashboardDrawerOpen: false,
      settings: {
        ...state.settings,
        experimentalAgentDashboardPopout: true,
        experimentalAgentDashboardMode: 'in-window',
        tabAutoGenerateTitle: false
      }
    })
  }, mainWorktreeId)

  await page.getByRole('button', { name: /Agent Dashboard/ }).click()
  const board = page.locator('[data-agent-dashboard-sheet]')
  await expect(board).toBeVisible()
  await board.getByRole('textbox', { name: 'Search agents' }).fill('run-time')
  await expect(board.getByText('Game over run duration', { exact: true })).toBeVisible()
  await expect(board.getByText(TITLE, { exact: true })).toHaveCount(0)

  await page.evaluate(
    ({ repoId, worktreeId, prompt, title }) => {
      const store = window.__store
      const state = store?.getState()
      if (!store || !state) {
        throw new Error('Quirky store is unavailable')
      }
      store.setState({
        repos: [
          ...state.repos,
          {
            id: repoId,
            path: '/Users/zpyoung/.workday-copy/projects/workday-runewright',
            displayName: 'workday-runewright',
            badgeColor: '',
            addedAt: 0
          }
        ]
      })
      state.setAgentStatus(
        'run-time-reviewer:11111111-1111-4111-8111-111111111111',
        { state: 'working', prompt, agentType: 'codex' },
        title,
        { updatedAt: Date.now(), stateStartedAt: Date.now() - 9 * 60_000 },
        { tabId: 'run-time-reviewer', worktreeId }
      )
    },
    { repoId: REPO_ID, worktreeId: WORKTREE_ID, prompt: PROMPT, title: TITLE }
  )

  const reviewer = board.getByRole('button', { name: new RegExp(`${TITLE} Working`) })
  await expect(reviewer).toBeVisible()
  await expect(reviewer.getByText(TITLE, { exact: true })).toBeVisible()
  await expect(board.getByText('run-time', { exact: true })).toBeVisible()
  await expect(board.getByText('Game over run duration', { exact: true })).toBeVisible()

  for (const theme of ['dark', 'light'] as const) {
    await page.evaluate(async (theme) => {
      await window.__store?.getState().updateSettingsOrThrow({
        theme,
        experimentalAgentDashboardPopout: true,
        experimentalAgentDashboardMode: 'in-window'
      })
    }, theme)
    await expect(page.locator('html')).toHaveClass(new RegExp(`\\b${theme}\\b`))
    await expect(reviewer).toBeVisible()
    await page.evaluate(
      () =>
        new Promise<void>((resolve) => {
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
        })
    )
    const cdp = await page.context().newCDPSession(page)
    try {
      await cdp.send('Page.captureScreenshot', { format: 'png' })
      const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' })
      const name = `agent-board-unlisted-reviewer-${theme}`
      const screenshot = testInfo.outputPath('appearance-screenshots', `${name}.png`)
      await mkdir(path.dirname(screenshot), { recursive: true })
      await writeFile(screenshot, Buffer.from(data, 'base64'))
      await testInfo.attach(name, { path: screenshot, contentType: 'image/png' })
    } finally {
      await cdp.detach()
    }
  }

  await reviewer.click()
  const notice = board.getByRole('alert').filter({
    hasText: "This agent's workspace isn't in the sidebar, so it can't be opened from the board."
  })
  await expect(notice).toBeVisible()
  await expect(board).toBeVisible()
  // toBeVisible ignores anything drawn over the message, so check it is the topmost element
  await expect
    .poll(() =>
      notice.evaluate((element) => {
        const box = element.getBoundingClientRect()
        const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)
        return hit !== null && element.contains(hit)
      })
    )
    .toBe(true)
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      })
  )
  const cdp = await page.context().newCDPSession(page)
  try {
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' })
    const name = 'agent-board-unlisted-reviewer-click-light'
    const screenshot = testInfo.outputPath('appearance-screenshots', `${name}.png`)
    await mkdir(path.dirname(screenshot), { recursive: true })
    await writeFile(screenshot, Buffer.from(data, 'base64'))
    await testInfo.attach(name, { path: screenshot, contentType: 'image/png' })
  } finally {
    await cdp.detach()
  }
})
