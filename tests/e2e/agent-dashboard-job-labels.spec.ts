import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { expect, test } from './helpers/quirky-app'
import { waitForActiveWorktree, waitForSessionReady } from './helpers/store'
import { QUIRKY_DISPATCH_PROMPT_LEAD_LINE } from '../../src/shared/quirky-dispatch-status-prompt'

const JOBS = [
  {
    prompt: `<pasted_content id="62ff"> From the user's avatar. WRK6-9 (project:github:zpyoung/workday-shopscout; don't file another). The user asked: "Compare ShopScout prices"`,
    label: 'Compare ShopScout prices'
  },
  {
    prompt: `<pasted_content id="de68"> From your avatar: From the user's avatar. Thanks, I have your check. The user asked: "Check Runewright Hard layouts"`,
    label: 'Check Runewright Hard layouts'
  },
  {
    prompt:
      'Read and carry out the brief at /workspace/workstreams/repository-names/brief.build.md',
    label: null
  },
  {
    prompt: `${QUIRKY_DISPATCH_PROMPT_LEAD_LINE}
You are working inside Quirky, a multi-agent IDE. You are a dispatched worker.
Your task ID is: task_d70e9b68236e

=== TASK ===
WRK2-20: show muted repos on week page`,
    customTitle: 'worker-task_d70e9b68236e',
    label: 'WRK2-20: show muted repos on week page'
  }
]

test('names a new job before its provider title arrives and keeps question replies out of its heading', async ({
  quirkyPage: page
}, testInfo) => {
  await waitForSessionReady(page)
  const worktreeId = await waitForActiveWorktree(page)
  const job = await page.evaluate(async (worktreeId) => {
    const store = window.__store
    const state = store?.getState()
    const settings = state?.settings
    if (!store || !state || !settings) {
      throw new Error('Quirky settings are unavailable')
    }
    const renamed = await state.updateWorktreeMeta(worktreeId, {
      displayName: 'wrk5-5-pin-a-message'
    })
    if (!renamed.ok) {
      throw new Error(renamed.error ?? 'Could not name the test workspace')
    }
    store.setState({
      agentDashboardDrawerOpen: false,
      settings: {
        ...settings,
        experimentalAgentDashboardPopout: true,
        experimentalAgentDashboardMode: 'in-window',
        tabAutoGenerateTitle: false
      }
    })
    const leafId = '00000000-0000-4000-8000-000000000065'
    const tab = store
      .getState()
      .createTab(worktreeId, undefined, undefined, { activate: false, initialLeafId: leafId })
    const paneKey = `${tab.id}:${leafId}`
    store.getState().updateTabTitle(tab.id, 'let me pin a')
    store
      .getState()
      .setAgentStatus(
        paneKey,
        { state: 'working', prompt: 'let me pin a', agentType: 'codex' },
        'Codex',
        { updatedAt: Date.now(), stateStartedAt: Date.now() },
        { tabId: tab.id, worktreeId }
      )
    return { paneKey, tabId: tab.id, worktreeId }
  }, worktreeId)

  await page.getByRole('button', { name: /Agent Dashboard/ }).click()
  const board = page.locator('[data-agent-dashboard-sheet]')
  await expect(board).toBeVisible()
  await expect(
    board
      .getByRole('button', { name: /You let me pin a/ })
      .getByText('wrk5-5-pin-a-message', { exact: true })
  ).toBeVisible()
  await page.evaluate(({ paneKey, tabId, worktreeId }) => {
    const state = window.__store?.getState()
    if (!state) {
      throw new Error('Quirky store is unavailable')
    }
    state.updateTabTitle(tabId, 'Pin a message to chat')
    state.setAgentStatus(
      paneKey,
      {
        state: 'done',
        prompt: '<send_user_message_question_reply> [{"answer":"One agent"}]',
        agentType: 'codex',
        lastAssistantMessage: 'Pinning is ready.'
      },
      'Codex',
      { updatedAt: Date.now(), stateStartedAt: Date.now() },
      { tabId, worktreeId }
    )
  }, job)
  await expect(board.getByText('Pin a message to chat', { exact: true })).toBeVisible()
  await expect(board.getByText(/send_user_message_question_reply/)).toHaveCount(0)
  await expect(board).toBeVisible()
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
    const screenshot = testInfo.outputPath('appearance-screenshots', 'agent-board-new-job.png')
    await mkdir(path.dirname(screenshot), { recursive: true })
    await writeFile(screenshot, Buffer.from(data, 'base64'))
    await testInfo.attach('agent-board-new-job', { path: screenshot, contentType: 'image/png' })
  } finally {
    await cdp.detach()
  }
})

test('labels avatar jobs and brief-file workers without delivery boilerplate', async ({
  quirkyPage: page
}, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  await waitForSessionReady(page)
  const worktreeId = await waitForActiveWorktree(page)
  await page.evaluate(
    ({ worktreeId, jobs }) => {
      const store = window.__store
      const settings = store?.getState().settings
      if (!store || !settings) {
        throw new Error('Quirky settings are unavailable')
      }
      store.setState({
        agentDashboardDrawerOpen: false,
        settings: {
          ...settings,
          experimentalAgentDashboardPopout: true,
          experimentalAgentDashboardMode: 'in-window',
          tabAutoGenerateTitle: true
        }
      })
      for (const [index, job] of jobs.entries()) {
        const state = store.getState()
        const leafId = `00000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`
        const tab = state.createTab(worktreeId, undefined, undefined, {
          activate: false,
          initialLeafId: leafId
        })
        state.updateTabTitle(tab.id, job.customTitle ?? job.prompt)
        if (job.customTitle) {
          state.setTabCustomTitle(tab.id, job.customTitle)
        }
        state.setAgentStatus(
          `${tab.id}:${leafId}`,
          { state: 'working', prompt: job.prompt, agentType: 'claude' },
          'Claude',
          { updatedAt: Date.now(), stateStartedAt: Date.now() },
          { tabId: tab.id, worktreeId }
        )
        store.getState().setGeneratedTabTitleFromAgentPrompt(`${tab.id}:${leafId}`, job.prompt)
      }
    },
    { worktreeId, jobs: JOBS }
  )

  await page.getByRole('button', { name: /Agent Dashboard/ }).click()
  const board = page.locator('[data-agent-dashboard-sheet]')
  await expect(board).toBeVisible()
  for (const job of JOBS) {
    if (job.label) {
      await expect(board.getByText(job.label, { exact: true })).toBeVisible()
    }
  }
  await expect(
    board.getByText(/worker-task_|pasted.content|From (?:your|the user's) avatar|brief\.build\.md/i)
  ).toHaveCount(0)

  for (const theme of ['dark', 'light'] as const) {
    await page.evaluate(async (theme) => {
      await window.__store?.getState().updateSettingsOrThrow({
        theme,
        experimentalAgentDashboardPopout: true,
        experimentalAgentDashboardMode: 'in-window'
      })
    }, theme)
    await expect(page.locator('html')).toHaveClass(new RegExp(`\\b${theme}\\b`))
    await expect(board).toBeVisible()
    await expect(board.getByText('Compare ShopScout prices', { exact: true })).toBeVisible()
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
      const name = `agent-board-job-labels-${theme}`
      const screenshot = testInfo.outputPath('appearance-screenshots', `${name}.png`)
      await mkdir(path.dirname(screenshot), { recursive: true })
      await writeFile(screenshot, Buffer.from(data, 'base64'))
      await testInfo.attach(name, { path: screenshot, contentType: 'image/png' })
    } finally {
      await cdp.detach()
    }
  }
})
