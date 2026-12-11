import { expect } from '@stablyai/playwright-test'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { launchAgentPickerFixture } from './launch.ts'
if (process.env.QUIRKY_BACKGROUND_LAUNCH !== '1') {
  throw new Error('Requires QUIRKY_BACKGROUND_LAUNCH=1')
}
const root = fileURLToPath(new URL('../../../', import.meta.url))
const parent = path.join(root, '.bench-fixtures')
mkdirSync(parent, { recursive: true })
const output = mkdtempSync(path.join(parent, 'omp-picker-search-'))
const { app, fixtureUrl } = await launchAgentPickerFixture(output)
const report = {
  scope:
    'Production AgentLaunchPicker and agent catalog in hidden Electron; supplied available agents, no PATH detection or terminal launch.'
}
try {
  const page = await app.firstWindow()
  const errors = []
  page.on('pageerror', (error) => {
    errors.push(error.message)
    console.error(error)
  })
  const baseline = process.env.QUIRKY_OMP_PICKER_BASELINE === '1'
  if (baseline) {
    fixtureUrl.searchParams.set('baseline', '1')
  }
  await page.goto(fixtureUrl.href)
  const trigger = page.getByRole('button', { name: 'Choose agent', exact: true })
  await trigger.click()
  const search = page.getByPlaceholder('Search models and agents')
  await search.fill('oh-my-pi')
  await expect(
    baseline
      ? page.getByText('No matching models or agents.')
      : page.getByRole('button', { name: 'Choose OMP', exact: true })
  ).toBeVisible()
  await page.evaluate(async () => {
    await Promise.all(
      document.getAnimations().map((animation) => animation.finished.catch(() => {}))
    )
  })
  const cdp = await page.context().newCDPSession(page)
  const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' })
  writeFileSync(
    path.join(output, baseline ? 'before.png' : 'after.png'),
    Buffer.from(data, 'base64')
  )
  if (!baseline) {
    await page.getByRole('button', { name: 'Choose OMP', exact: true }).click()
    await page.getByRole('button', { name: 'Done', exact: true }).click()
    await expect(page.getByText('Selected agent: omp', { exact: true })).toBeVisible()
    await expect(search).toBeHidden()
    await trigger.click()
    await search.fill('oh my pi')
    await expect(page.getByRole('button', { name: 'Choose OMP', exact: true })).toBeVisible()
  }
  report.baseline = baseline
  expect(errors).toEqual([])
  report.windows = await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows().map((window) => ({
      visible: window.isVisible(),
      focused: window.isFocused()
    }))
  )
  expect(report.windows.every((window) => !window.visible && !window.focused)).toBe(true)
} finally {
  writeFileSync(path.join(output, 'report.json'), `${JSON.stringify(report, null, 2)}\n`)
  console.log(`OMP picker search evidence: ${output}`)
  await app.close()
}
