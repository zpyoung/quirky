import type { Page } from '@stablyai/playwright-test'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test, expect } from './quirky-app'
import { z } from 'zod'

const key = 'quirky.workstreams'

export type WorkstreamsLiveDevJourney = {
  initial: string
  changed: string
  reloadMs: number
  draftPreserved: boolean
  liaisonPolicyUpdated: boolean
  syntaxRejected: boolean
  rejected: string
  rolledBack: string
  resumed: string
  unlinked: boolean
}

export async function exerciseWorkstreamsPanel(
  page: Page,
  root: string,
  first: { hash: string },
  rebuild: () => Promise<{ hash: string }>,
  getDevDiagnostics: () => string,
  resetDevDiagnostics: () => void
): Promise<WorkstreamsLiveDevJourney> {
  page.on('pageerror', (error) => console.error('[workstreams-panel]', error.message))
  const frame = page.frameLocator('iframe[title="Workstreams"]')
  const click = async (name: string | RegExp) => {
    const button = frame.getByRole('button', { name, exact: typeof name === 'string' })
    await expect(button).toBeVisible({ timeout: 20000 })
    await expect(button).toBeEnabled()
    await button.dispatchEvent('click')
  }

  // Wait for Workstreams dashboard to load cleanly
  await expect(frame.getByRole('button', { name: 'Create', exact: true })).toBeVisible({
    timeout: 30000
  })

  const cdp = await page.context().newCDPSession(page)
  const capture = async (name: string) => {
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
    await cdp.send('Page.captureScreenshot', { format: 'png' })
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' })
    const dir = test.info().outputPath('appearance-screenshots')
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, `${name}.png`), Buffer.from(data, 'base64'))
  }

  try {
    // Create a manual workstream via the dashboard UI
    await frame.getByLabel('Workstream name').fill('Checkout Cutover')
    await frame.getByLabel('Goal or brief').fill('Ship Workstreams plugin cleanly')
    await click('Create')
    await expect(frame.getByText('Checkout Cutover').first()).toBeVisible({ timeout: 20000 })
    await expect(frame.locator('[data-workstream-status]')).toContainText(/^(Active|Stopped) ·/)
    await expect(frame.getByText(/Liaison unavailable; routed directly to owner\./)).toBeVisible({
      timeout: 15000
    })
    const overview = z
      .object({ active: z.array(z.object({ id: z.string(), name: z.string() })) })
      .parse(
        await page.evaluate(
          (pluginKey) =>
            window.api.plugins.invokeCommand({
              pluginKey,
              commandId: 'panel.read',
              args: { projectKey: 'folder:workstreams-proof', view: 'overview' }
            }),
          key
        )
      )
    const workstream = overview.active.find((ws) => ws.name === 'Checkout Cutover')
    if (!workstream) {
      throw new Error('Created workstream was not found')
    }
    for (const update of [
      {
        action: 'summary.set',
        payload: {
          stand: 'Checking checkout changes',
          next: 'Open the review',
          risks: 'Migration needs approval',
          reason: 'progress-proof'
        }
      },
      {
        action: 'decision.request',
        payload: {
          question: 'May I apply the checkout migration?',
          options: [
            { id: 'yes', label: 'Apply migration' },
            { id: 'no', label: 'Leave it unchanged' }
          ]
        }
      }
    ]) {
      expect(
        await page.evaluate(
          ({ pluginKey, id, update }) =>
            window.api.plugins.invokeCommand({
              pluginKey,
              commandId: 'panel.action',
              args: {
                projectKey: 'folder:workstreams-proof',
                action: update.action,
                payload: { workstreamId: id, ...update.payload }
              }
            }),
          { pluginKey: key, id: workstream.id, update }
        )
      ).toMatchObject({ ok: true })
    }
    await click('Refresh')
    const progress = frame.getByRole('region', { name: 'Work progress', exact: true })
    await expect(progress).toContainText('No linked issue')
    await expect(progress).toContainText('Checking checkout changes')
    await expect(progress).toContainText('Summary reported:')
    await expect(progress.locator('dd').nth(2)).not.toContainText('Checking checkout changes')
    await expect(progress).toContainText('Open the review')
    await expect(progress).toContainText('Waiting on you: May I apply the checkout migration?')
    await expect(progress).toContainText('Not applicable to folders', { timeout: 15000 })
    await expect(progress).toContainText('No recorded agents')
    await expect(
      frame.getByRole('button', { name: /Checkout Cutover.*Waiting for a decision/ })
    ).toHaveAttribute('aria-pressed', 'true')
    expect(
      await progress.evaluate((section) => {
        const create = document.querySelector('.ws-create')
        return Boolean(
          create && section.compareDocumentPosition(create) & Node.DOCUMENT_POSITION_FOLLOWING
        )
      })
    ).toBe(true)
    for (const theme of ['light', 'dark'] as const) {
      await page.evaluate((theme) => window.__store?.getState().updateSettings({ theme }), theme)
      await progress.evaluate((section) =>
        section.scrollIntoView({ block: 'start', behavior: 'instant' })
      )
      await capture(`workstreams-progress-${theme}`)
    }
    await capture('workstreams-dashboard')

    // Check Decisions and Archive tabs render cleanly
    await frame.getByRole('tab', { name: 'Decisions' }).dispatchEvent('click')
    await capture('workstreams-decisions')
    await frame.getByRole('tab', { name: 'Archive' }).dispatchEvent('click')
    await capture('workstreams-archive')
    await frame.getByRole('tab', { name: 'Active' }).dispatchEvent('click')
    await expect(frame.getByText('Checkout Cutover').first()).toBeVisible({ timeout: 15000 })

    const tool = (name: string, input: Record<string, unknown>) =>
      page.evaluate(
        ({ pluginKey, name, input }) =>
          window.api.plugins.invokeCommand({
            pluginKey,
            commandId: 'tools.dispatch',
            args: { method: 'call', projectKey: 'folder:workstreams-proof', name, input }
          }),
        { pluginKey: key, name, input }
      )
    const stopped = z.object({ ok: z.literal(true), value: z.object({ id: z.string() }) }).parse(
      await tool('workstreams_create', {
        name: "WRK2-9: Show which days I haven't read yet",
        goal: "Show which days I haven't read yet",
        orchestratorAgent: 'restart-proof-unavailable'
      })
    ).value
    await click('Refresh')
    await click(/^WRK2-9: Show which days/)
    await expect
      .poll(async () => {
        await click('Refresh')
        return frame.locator('[data-workstream-status]').textContent()
      })
      .toContain('Stopped')
    await expect(frame.getByRole('button', { name: 'Restart agent', exact: true })).toBeVisible()
    for (const theme of ['light', 'dark'] as const) {
      await page.evaluate((theme) => window.__store?.getState().updateSettings({ theme }), theme)
      await capture(`workstreams-restart-${theme}`)
    }
    await click('Restart agent')
    await expect(frame.getByRole('alert')).toContainText('could not start')
    await expect(frame.locator('[data-workstream-status]')).toContainText('Stopped')
    await click('Safe close preview')
    await expect(frame.getByRole('region', { name: 'Safe close preview' })).toBeVisible()
    await capture('workstreams-stopped-close-preview')
    await click('Archive workstream')
    await expect(frame.getByRole('button', { name: /^WRK2-9: Show which days/ })).toHaveCount(0)
    expect(await tool('workstreams_show', { id: stopped.id })).toMatchObject({
      ok: true,
      value: { status: 'archived' }
    })
    await frame.getByRole('tab', { name: 'Archive' }).dispatchEvent('click')
    await click('Reopen')
    await expect(frame.locator('[data-workstream-status]')).toContainText('Active')
    await expect(frame.getByRole('button', { name: 'Restart agent', exact: true })).toBeVisible()
    for (const theme of ['light', 'dark'] as const) {
      await page.evaluate((theme) => window.__store?.getState().updateSettings({ theme }), theme)
      await capture(`workstreams-reopened-restart-${theme}`)
    }
    await click('Restart agent')
    await expect(frame.getByRole('alert')).toContainText('could not start')
    await expect(frame.locator('[data-workstream-status]')).toContainText('Stopped')
    await click('Safe close preview')
    await click('Archive workstream')
    await click(/^Checkout Cutover/)

    // the owner's case: a workstream started while the Workstreams tab sat behind another tab
    // shows up when they switch back, without Refresh
    const activeHeading = frame.locator('.ws-list > strong')
    const activeBefore = Number(/\((\d+)\)/.exec((await activeHeading.textContent()) ?? '')?.[1])
    const workstreamsTabId = await page.evaluate((pluginKey) => {
      const store = window.__store
      const worktreeId = store?.getState().activeWorktreeId
      if (!store || !worktreeId) {
        throw new Error('Store unavailable')
      }
      const state = store.getState()
      const pluginTab = state.unifiedTabsByWorktree[worktreeId]?.find(
        (tab) => tab.contentType === 'plugin' && tab.entityId.startsWith(`plugin:${pluginKey}/`)
      )
      if (!pluginTab) {
        throw new Error('Workstreams tab was not found')
      }
      const other = state.createTab(worktreeId, undefined, undefined, { activate: true })
      state.setActiveTab(other.id)
      state.setActiveTabType('terminal', worktreeId)
      return pluginTab.id
    }, key)
    const panelFrame = page.locator('iframe[title="Workstreams"]')
    await expect(panelFrame).toBeHidden()
    const quiet = z
      .object({ ok: z.literal(true), value: z.object({ id: z.string() }) })
      .parse(
        await tool('workstreams_create', { name: 'Snooze a change', launchOrchestrator: false })
      ).value
    await page.evaluate((tabId) => {
      const state = window.__store?.getState()
      state?.activateTab(tabId)
      state?.setActiveTabType('plugin', state.activeWorktreeId)
    }, workstreamsTabId)
    await expect(panelFrame).toBeVisible()
    await expect(activeHeading).toHaveText(`Active (${activeBefore + 1})`)
    const quietRow = frame.getByRole('button', { name: /^Snooze a change/ })
    await expect(quietRow).toContainText('No agent is working · No report recorded')
    await expect(quietRow).toHaveAttribute('aria-pressed', 'false')
    await expect(frame.getByRole('button', { name: /^Checkout Cutover/ })).toHaveAttribute(
      'aria-pressed',
      'true'
    )
    for (const theme of ['light', 'dark'] as const) {
      await page.evaluate((theme) => window.__store?.getState().updateSettings({ theme }), theme)
      await click(/^Checkout Cutover/)
      await expect(quietRow).toHaveAttribute('aria-pressed', 'false')
      await expect(quietRow).toContainText('No agent is working · No report recorded')
      await capture(`workstreams-background-progress-${theme}`)
    }

    const action = (action: string, payload: Record<string, unknown>) =>
      page.evaluate(
        ({ pluginKey, action, payload }) =>
          window.api.plugins.invokeCommand({
            pluginKey,
            commandId: 'panel.action',
            args: { projectKey: 'folder:workstreams-proof', action, payload }
          }),
        { pluginKey: key, action, payload: { workstreamId: quiet.id, ...payload } }
      )
    const decision = z
      .object({ ok: z.literal(true), decision: z.object({ id: z.string() }) })
      .parse(await action('decision.request', { question: 'Ready to finish?' })).decision
    const task = z
      .object({ ok: z.literal(true), value: z.object({ todo: z.object({ id: z.string() }) }) })
      .parse(await tool('workstreams_todo_add', { id: quiet.id, text: 'Merge both repos' }))
      .value.todo
    expect(
      await tool('workstreams_todo_update', { id: quiet.id, todoId: task.id, state: 'done' })
    ).toMatchObject({ ok: true })
    expect(
      await tool('workstreams_summary_set', {
        id: quiet.id,
        stand: 'Merged in both repos.',
        next: 'Pull both repos and restart the digest service to see it.',
        risks: 'Restart interrupts the running digest.',
        reason: 'final_report'
      })
    ).toMatchObject({ ok: true })
    expect(
      await action('decision.answer', { decisionId: decision.id, text: 'Finished' })
    ).toMatchObject({ ok: true })
    await click('Refresh')
    await expect(frame.getByRole('button', { name: /^Snooze a change/ })).toHaveCount(0)
    await frame.getByRole('tab', { name: 'Archive' }).dispatchEvent('click')
    await expect(frame.getByText('Merged in both repos.', { exact: false })).toBeVisible()
    await expect(
      frame.getByText('Next: Pull both repos and restart the digest service to see it.')
    ).toBeVisible()
    await expect(frame.getByText('Risks: Restart interrupts the running digest.')).toBeVisible()
    await expect(frame.getByText('Completed: all tracked tasks are done.')).toBeVisible()
    for (const theme of ['light', 'dark'] as const) {
      await page.evaluate((theme) => window.__store?.getState().updateSettings({ theme }), theme)
      await frame.getByRole('tab', { name: 'Archive' }).dispatchEvent('click')
      await expect(frame.getByText('Completed: all tracked tasks are done.')).toBeVisible()
      await expect(
        frame.getByText('Next: Pull both repos and restart the digest service to see it.')
      ).toBeVisible()
      await capture(`workstreams-completed-report-${theme}`)
    }
    await frame.getByRole('tab', { name: 'Active' }).dispatchEvent('click')
    await expect(frame.getByText('Checkout Cutover').first()).toBeVisible({ timeout: 15000 })

    // Type an unsent task draft and verify it survives hot reload
    const draftText = 'Unsent draft survives hot reload'
    const todoInput = frame.getByLabel('Add a task…')
    await expect(todoInput).toBeVisible({ timeout: 15000 })
    await todoInput.fill(draftText)

    // Live edit BOTH dashboard UI and liaison routing policy under quirky plugin dev
    const htmlPath = join(root, 'src/ui/workstreams.html')
    const localesPath = join(root, 'src/ui/locales.js')
    const decisionsPath = join(root, 'src/domain/workstream-decisions.ts')
    const workerPath = join(root, 'src/worker.ts')

    const originalHtml = await readFile(htmlPath, 'utf8')
    const originalLocales = await readFile(localesPath, 'utf8')
    const originalDecisions = await readFile(decisionsPath, 'utf8')
    const originalWorker = await readFile(workerPath, 'utf8')

    const updatedPolicyNotice = 'Liaison policy v2: direct owner fallback active.'
    const started = Date.now()
    await writeFile(htmlPath, originalHtml.replace('>Refresh<', '>Reload workstreams<'))
    await writeFile(
      localesPath,
      originalLocales.replace("refresh: 'Refresh'", "refresh: 'Reload workstreams'")
    )
    await writeFile(
      decisionsPath,
      originalDecisions.replace(
        'Liaison unavailable; routed directly to owner.',
        updatedPolicyNotice
      )
    )

    const changed = await rebuild()
    expect(changed.hash).not.toBe(first.hash)

    await expect(
      frame.getByRole('button', { name: 'Reload workstreams', exact: true })
    ).toBeVisible({ timeout: 30000 })
    const reloadMs = Date.now() - started

    // Verify workstream state, updated liaison routing policy, and unsent draft all survived reload
    await expect(frame.getByText('Checkout Cutover').first()).toBeVisible({ timeout: 15000 })
    await expect(frame.getByText(new RegExp(updatedPolicyNotice.replace('.', '\\.')))).toBeVisible({
      timeout: 15000
    })
    await expect(frame.getByLabel('Add a task…')).toHaveValue(draftText, { timeout: 15000 })
    await capture('workstreams-reloaded')

    const status = () =>
      page.evaluate(
        async (pluginKey) =>
          (await window.api.plugins.list()).find((p) => p.pluginKey === pluginKey),
        key
      )

    const manage = (action: 'rollback' | 'resume' | 'unlink') =>
      page.evaluate(
        async ({ action, pluginKey }) => {
          const active = (await window.api.plugins.list()).find((p) => p.pluginKey === pluginKey)
          if (!active?.generation || !window.api.plugins.manage) {
            throw new Error(`No active revision for ${action}`)
          }
          return window.api.plugins.manage({
            action,
            pluginKey,
            expectedGeneration: active.generation
          })
        },
        { action, pluginKey: key }
      )

    // 1. Real syntax error: dev watcher rejects build, ready.json & active revision stay unchanged
    const readyFile = join(root, '.quirky', 'ready.json')
    const previousReady = await readFile(readyFile, 'utf8')
    resetDevDiagnostics()
    await writeFile(workerPath, 'export default { prepare(')
    await expect
      .poll(() => getDevDiagnostics(), { timeout: 25000 })
      .toMatch(/build failed|\[error\]|expected/i)
    expect(await readFile(readyFile, 'utf8')).toBe(previousReady)
    expect((await status())?.revision).toBe(changed.hash)

    // 2. Runtime prepare failure: candidate builds, host rejects it and retains working build
    await writeFile(
      workerPath,
      'export default { prepare() { throw new Error("Rejected liaison routing build") } }'
    )
    const broken = await rebuild()
    await expect
      .poll(async () => (await status())?.failedRevision, { timeout: 25000 })
      .toBe(broken.hash)
    expect((await status())?.revision).toBe(changed.hash)
    await expect(
      frame.getByRole('button', { name: 'Reload workstreams', exact: true })
    ).toBeVisible()

    // 3. Restore valid source, verify failedRevision clears
    await writeFile(workerPath, originalWorker)
    const restored = await rebuild()
    expect(restored.hash).toBe(changed.hash)
    await expect.poll(async () => (await status())?.failedRevision, { timeout: 25000 }).toBeFalsy()

    // 4. Rollback to first working revision (paused tracking), verify UI reverts to Refresh
    await manage('rollback')
    await expect.poll(status, { timeout: 20000 }).toMatchObject({
      revision: first.hash,
      paused: true
    })
    await expect(frame.getByRole('button', { name: 'Refresh', exact: true })).toBeVisible({
      timeout: 20000
    })

    // 5. Resume tracking, verify latest working revision (changed.hash) activates again
    await manage('resume')
    await expect.poll(status, { timeout: 20000 }).toMatchObject({
      revision: changed.hash,
      paused: false
    })
    await expect(
      frame.getByRole('button', { name: 'Reload workstreams', exact: true })
    ).toBeVisible({ timeout: 20000 })

    // 6. Unlink local development folder cleanly without losing state
    await manage('unlink')
    await expect.poll(async () => Boolean((await status())?.isDev), { timeout: 20000 }).toBe(false)

    const outcome: WorkstreamsLiveDevJourney = {
      initial: first.hash,
      changed: changed.hash,
      reloadMs,
      draftPreserved: true,
      liaisonPolicyUpdated: true,
      syntaxRejected: true,
      rejected: broken.hash,
      rolledBack: first.hash,
      resumed: changed.hash,
      unlinked: true
    }
    console.log(JSON.stringify(outcome))
    return outcome
  } finally {
    await cdp.detach()
  }
}
