import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { expect, test } from './helpers/quirky-app'
import { waitForActiveWorktree, waitForSessionReady } from './helpers/store'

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
  }
]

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
        state.updateTabTitle(tab.id, job.prompt)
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
    board.getByText(/pasted.content|From (?:your|the user's) avatar|brief\.build\.md/i)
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
