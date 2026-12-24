import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { expect, test } from './helpers/quirky-app'
import { waitForActiveWorktree, waitForSessionReady } from './helpers/store'

// The agent lines on Workspace board cards in round 18, as the accessibility tree read them.
const JOBS = [
  {
    prompt: `From the user's avatar, on this computer. The user asks: "WRK5-7 in Roundtable: nobody ever s...`,
    label: 'WRK5-7 in Roundtable: nobody ever s...'
  },
  {
    prompt: `<pasted_content id="6972"> Feature (the user's words): "Let me put my own short label on a ch...`,
    label: `Feature (the user's words): "Let me put my own short label on a ch...`
  }
]

test('names each job on a Workspace board card without the avatar or paste wrapper', async ({
  quirkyPage: page
}, testInfo) => {
  await waitForSessionReady(page)
  const worktreeId = await waitForActiveWorktree(page)
  await page.evaluate(
    ({ worktreeId, jobs }) => {
      const store = window.__store
      const state = store?.getState()
      if (!store || !state) {
        throw new Error('Quirky store is unavailable')
      }
      const secondary = Object.values(state.worktreesByRepo)
        .flat()
        .find((entry) => entry.branch.replace(/^refs\/heads\//, '') === 'e2e-secondary')
      if (!secondary) {
        throw new Error('seeded e2e-secondary worktree not found')
      }
      // Why: a card with more than one agent folds them into a summary pill, so each card gets one job.
      const worktreeIds = [worktreeId, secondary.id]
      jobs.forEach((job, index) => {
        const target = worktreeIds[index]
        if (!target) {
          throw new Error('no worktree for this job')
        }
        const leafId = `00000000-0000-4000-8000-00000000016${index}`
        const tab = store
          .getState()
          .createTab(target, undefined, undefined, { activate: false, initialLeafId: leafId })
        store.getState().updateTabTitle(tab.id, job.prompt)
        store
          .getState()
          .setAgentStatus(
            `${tab.id}:${leafId}`,
            { state: 'working', prompt: job.prompt, agentType: 'claude' },
            'Claude',
            { updatedAt: Date.now(), stateStartedAt: Date.now() },
            { tabId: tab.id, worktreeId: target }
          )
      })
      state.setSidebarOpen(true)
    },
    { worktreeId, jobs: JOBS }
  )

  await page.getByRole('button', { name: 'Workspace board', exact: true }).click()
  const board = page.locator('[data-workspace-board-sheet]')
  await expect(board).toBeVisible()
  for (const job of JOBS) {
    await expect(board.getByText(job.label, { exact: true }).first()).toBeVisible()
  }
  await expect(board.getByText(/From the user's avatar|<pasted_content/)).toHaveCount(0)

  const cdp = await page.context().newCDPSession(page)
  try {
    await cdp.send('Page.captureScreenshot', { format: 'png' })
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' })
    const screenshot = testInfo.outputPath(
      'appearance-screenshots',
      'workspace-board-job-labels.png'
    )
    await mkdir(path.dirname(screenshot), { recursive: true })
    await writeFile(screenshot, Buffer.from(data, 'base64'))
    await testInfo.attach('workspace-board-job-labels', {
      path: screenshot,
      contentType: 'image/png'
    })
  } finally {
    await cdp.detach()
  }
})
