import type { Page } from '@stablyai/playwright-test'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test, expect } from './quirky-app'

const key = 'quirky.pipelines'

export type PipelinesLiveDevJourney = {
  initial: string
  changed: string
  reloadMs: number
  syntaxRejected: boolean
  rejected: string
  rolledBack: string
  resumed: string
  unlinked: boolean
  editedRevision: number
}

export async function exercisePipelinesPanel(
  page: Page,
  root: string,
  first: { hash: string },
  rebuild: (edit?: string | RegExp) => Promise<{ hash: string }>,
  getDevDiagnostics: () => string,
  resetDevDiagnostics: () => void
): Promise<PipelinesLiveDevJourney> {
  const frame = page.frameLocator('iframe[title="Pipelines"]')
  const click = async (name: string | RegExp) => {
    const button = frame.getByRole('button', { name, exact: typeof name === 'string' })
    await expect(button).toBeVisible({ timeout: 20000 })
    await expect(button).toBeEnabled()
    await button.dispatchEvent('click')
  }

  // Wait for starter library definitions to seed and render
  await expect(frame.getByRole('button', { name: /Feature \(r1\)/ })).toBeVisible({
    timeout: 30000
  })
  await expect(frame.getByRole('button', { name: /Bug fix \(r1\)/i })).toBeVisible()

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
    await capture('pipelines-library')

    // Switch to YAML editor, edit Feature description, save r2, verify #1014 revisions & diff
    await click(/Feature \(r1\)/)
    await click('YAML')
    const editor = frame.getByLabel('Pipeline YAML editor')
    await expect(editor).toBeVisible()
    const yaml = await editor.inputValue()
    const updatedYaml = yaml.includes('description:')
      ? yaml.replace(/description:.*/, 'description: Feature workflow verified on frozen host')
      : `${yaml}\ndescription: Feature workflow verified on frozen host\n`
    await editor.fill(updatedYaml)
    await click('Save YAML')
    await expect(frame.getByRole('button', { name: /Feature \(r2\)/ })).toBeVisible({
      timeout: 20000
    })
    await click('Revisions')
    await expect(frame.getByText(/r2 \(/)).toBeVisible({ timeout: 15000 })
    await capture('pipelines-editor')

    await click(/Bug fix \(r1\)/)
    await click('Visual')
    const inherits = frame
      .getByRole('region', { name: 'What new agent sessions inherit' })
      .getByRole('combobox')
      .first()
    await expect(inherits).toHaveValue('')
    await inherits.selectOption('evidence-only')
    await expect(frame.getByRole('button', { name: /Bug fix \(r2\)/ })).toBeVisible({
      timeout: 20000
    })
    await expect(inherits).toHaveValue('evidence-only')
    await capture('pipelines-handoff')

    // Check Run History and Settings tabs work cleanly without Workstreams active
    await frame.getByRole('tab', { name: 'Run History' }).dispatchEvent('click')
    await expect(frame.getByText(/No pipeline runs recorded/)).toBeVisible({ timeout: 15000 })
    await capture('pipelines-history')
    await frame.getByRole('tab', { name: 'Settings' }).dispatchEvent('click')
    const keepContent = frame.getByRole('checkbox', { name: 'Keep the content of new runs' })
    await expect(keepContent).not.toBeChecked()
    await keepContent.dispatchEvent('click')
    await expect(keepContent).toBeChecked()
    await frame.getByLabel('Delete after (days)').fill('14')
    await click('Save')
    await expect(frame.getByText('No run content is kept for this project.')).toBeVisible()
    await frame.getByRole('tab', { name: 'Library' }).dispatchEvent('click')
    await click('Refresh')
    await frame.getByRole('tab', { name: 'Settings' }).dispatchEvent('click')
    await expect(frame.getByLabel('Delete after (days)')).toHaveValue('14', { timeout: 15000 })
    await expect(keepContent).toBeChecked()
    await capture('pipelines-settings')
    await frame.getByRole('tab', { name: 'Library' }).dispatchEvent('click')
    await expect(frame.getByRole('button', { name: /Feature \(r2\)/ })).toBeVisible()

    // Live edit BOTH UI and gate policy under quirky plugin dev on the frozen host
    const htmlPath = join(root, 'src/ui/pipelines.html')
    const localesPath = join(root, 'src/ui/locales.js')
    const gatePath = join(root, 'src/gates/gate-evaluator.ts')
    const workerPath = join(root, 'src/worker.ts')

    const originalHtml = await readFile(htmlPath, 'utf8')
    const originalLocales = await readFile(localesPath, 'utf8')
    const originalGate = await readFile(gatePath, 'utf8')
    const originalWorker = await readFile(workerPath, 'utf8')

    const updatedGatePolicy =
      'Gate policy v2: positive verification evidence required for all expected members.'
    const started = Date.now()
    await writeFile(htmlPath, originalHtml.replace('>Refresh<', '>Reload pipelines<'))
    await writeFile(
      localesPath,
      originalLocales.replace("refresh: 'Refresh'", "refresh: 'Reload pipelines'")
    )
    await writeFile(
      gatePath,
      originalGate.replace(
        'No scope members were available to produce positive verification evidence.',
        updatedGatePolicy
      )
    )

    const changed = await rebuild(updatedGatePolicy)
    expect(changed.hash).not.toBe(first.hash)

    await expect(frame.getByRole('button', { name: 'Reload pipelines', exact: true })).toBeVisible({
      timeout: 30000
    })
    const reloadMs = Date.now() - started
    await expect(frame.getByRole('button', { name: /Feature \(r2\)/ })).toBeVisible()
    await capture('pipelines-reloaded')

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

    // 2. Runtime prepare failure: builds a candidate hash, host rejects it and retains working build
    await writeFile(
      workerPath,
      'export default { prepare() { throw new Error("Rejected gate policy build") } }'
    )
    const broken = await rebuild()
    await expect
      .poll(async () => (await status())?.failedRevision, { timeout: 25000 })
      .toBe(broken.hash)
    expect((await status())?.revision).toBe(changed.hash)
    await expect(frame.getByRole('button', { name: 'Reload pipelines', exact: true })).toBeVisible()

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
    await expect(frame.getByRole('button', { name: 'Reload pipelines', exact: true })).toBeVisible({
      timeout: 20000
    })

    // 6. Unlink local development folder cleanly
    await manage('unlink')
    await expect.poll(async () => Boolean((await status())?.isDev), { timeout: 20000 }).toBe(false)

    const outcome: PipelinesLiveDevJourney = {
      initial: first.hash,
      changed: changed.hash,
      reloadMs,
      syntaxRejected: true,
      rejected: broken.hash,
      rolledBack: first.hash,
      resumed: changed.hash,
      unlinked: true,
      editedRevision: 2
    }
    console.log(JSON.stringify(outcome))
    return outcome
  } finally {
    await cdp.detach()
  }
}
