/// <reference lib="es2024.promise" />
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { ElectronApplication, Locator, Page, TestInfo } from '@stablyai/playwright-test'
import type { BaseWindow, MessageBoxOptions, MessageBoxReturnValue } from 'electron'
import type { LocalModuleResult } from '../../src/shared/local-modules/control'
import { quirkyCliResult } from './helpers/compiled-quirky-cli'
import {
  installLocalModulePlanHost,
  PLAN_BINDING_ID,
  PLAN_ENTRY,
  PLAN_MODULE,
  stagedPlan
} from './helpers/local-modules-settings-plan'
import { createVisualThemeSource, THEME_MODULE_ID } from './helpers/local-modules-visual-sources'
import { expect, test } from './helpers/quirky-app'

const FIRST_EDIT = 'Theme — first local edit'
const SECOND_EDIT = 'Theme — second local edit'

test.use({ seedTestRepo: false, quirkyAppExtraArgs: ['--local-modules'] })

async function nativeApprovalResponses(app: ElectronApplication) {
  const probe = await app.evaluateHandle(({ dialog }) => {
    const original = dialog.showMessageBox
    const show = original.bind(dialog)
    let shown = 0
    let pending:
      | {
          options: MessageBoxOptions
          respond: (answer: MessageBoxReturnValue) => void
        }
      | undefined

    // Leave the host's real approval request pending until the test answers it.
    dialog.showMessageBox = (...args: [MessageBoxOptions] | [BaseWindow, MessageBoxOptions]) => {
      const options = args.length === 1 ? args[0] : args[1]
      if (options.title !== 'Approve Local Module Source') {
        return args.length === 1 ? show(args[0]) : show(args[0], args[1])
      }
      if (pending) {
        throw new Error('Local module approval prompts must not overlap')
      }
      shown += 1
      const { promise, resolve } = Promise.withResolvers<MessageBoxReturnValue>()
      pending = { options, respond: resolve }
      return promise
    }

    return {
      count: () => shown,
      prompt: () => ({ buttons: pending?.options.buttons, detail: pending?.options.detail }),
      answer(button: string) {
        const response = pending?.options.buttons?.indexOf(button) ?? -1
        if (!pending || response < 0) {
          throw new Error(`No native approval button: ${button}`)
        }
        const { respond } = pending
        pending = undefined
        respond({ response, checkboxChecked: false })
      },
      restore() {
        dialog.showMessageBox = original
        if (pending) {
          pending.respond({ response: pending.options.cancelId ?? 0, checkboxChecked: false })
          pending = undefined
        }
      }
    }
  })
  return {
    count: () => probe.evaluate((state) => state.count()),
    async answer(root: string, button: 'Cancel' | 'Approve Source') {
      await expect
        .poll(() => probe.evaluate((state) => state.prompt()))
        .toMatchObject({
          buttons: ['Cancel', 'Approve Source'],
          detail: expect.stringContaining(root)
        })
      expect((await probe.evaluate((state) => state.prompt())).detail).toContain(THEME_MODULE_ID)
      await probe.evaluate((state, choice) => state.answer(choice), button)
    },
    async restore() {
      await probe.evaluate((state) => state.restore())
      await probe.dispose()
    }
  }
}

async function previewSelection(section: Locator, root: string): Promise<Locator> {
  await section.getByRole('textbox', { name: 'Source root', exact: true }).fill(root)
  await section
    .getByRole('textbox', { name: 'Module selection', exact: true })
    .fill(THEME_MODULE_ID)
  await section.getByRole('button', { name: 'Preview selection', exact: true }).click()
  const preview = section.getByRole('region', { name: 'Selection preview', exact: true })
  await expect(preview).toContainText(root)
  await expect(
    preview.getByRole('listitem').filter({ hasText: THEME_MODULE_ID }).first()
  ).toBeVisible()
  return preview
}

async function capture(page: Page, section: Locator, testInfo: TestInfo, theme: 'light' | 'dark') {
  await expect(page.locator('html')).toHaveClass(new RegExp(`\\b${theme}\\b`))
  await captureTarget(
    page,
    section.getByRole('heading', { name: 'Local modules', exact: true }),
    testInfo,
    `local-modules-${theme}`
  )
}

async function captureTarget(page: Page, target: Locator, testInfo: TestInfo, name: string) {
  await target.evaluate((element) => {
    element.scrollIntoView({ block: 'start' })
  })
  const cdp = await page.context().newCDPSession(page)
  try {
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' })
    const path = testInfo.outputPath('appearance-screenshots', `${name}.png`)
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, Buffer.from(data, 'base64'))
    await testInfo.attach(name, { path, contentType: 'image/png' })
  } finally {
    await cdp.detach()
  }
}

test('previews, approves, rolls back and resets local modules without reloading Settings', async ({
  electronApp,
  quirkyPage: page
}, testInfo) => {
  await expect(page).toHaveURL(/^file:.*\/out\/renderer\/local-index\.html(?:[?#].*)?$/)
  await page.setViewportSize({ width: 1440, height: 1040 })
  const navigations: string[] = []
  page.on('requestfailed', (request) => {
    if (request.url().startsWith('quirky-local-module:')) {
      console.error('Module resource failed', request.resourceType(), request.failure()?.errorText)
    }
  })
  page.on('response', (response) => {
    if (response.url().startsWith('quirky-local-module:') && !response.ok()) {
      console.error('Module resource refused', response.request().resourceType(), response.status())
    }
  })
  page.on('framenavigated', (frame) => {
    if (frame === page.mainFrame()) {
      navigations.push(frame.url())
    }
  })

  const profile = await electronApp.evaluate(({ app }) => app.getPath('userData'))
  const status = async () =>
    (await quirkyCliResult<LocalModuleResult>(profile, ['dev', 'status'], 10_000)).status
  const source = await createVisualThemeSource(testInfo.outputPath('source folder'), FIRST_EDIT)
  const rival = await createVisualThemeSource(
    testInfo.outputPath('other folder'),
    'Theme — competing edit'
  )

  const show = (name: 'Developer' | 'Appearance') =>
    page.getByRole('button', { name, exact: true }).click()
  const themeGroup = (name: string) => page.getByRole('radiogroup', { name, exact: true })
  const section = page.getByRole('region', { name: 'Local modules', exact: true })
  const bindings = section.locator('[data-local-module-binding]')
  await page.getByRole('button', { name: 'Account', exact: true }).click()
  await page.getByRole('menuitem', { name: 'Settings', exact: true }).click()
  await show('Appearance')
  await themeGroup('Theme').getByRole('radio', { name: 'Light', exact: true }).click()
  await show('Developer')
  await expect(section.getByRole('button', { name: 'Disable local development' })).toBeEnabled()
  const initial = await status()
  expect(initial).toMatchObject({ available: true, enabled: true, bindings: [] })

  const bindingId =
    await test.step('Refuse the Settings request and approve a new request from the CLI', async () => {
      const approvals = await nativeApprovalResponses(electronApp)
      try {
        await previewSelection(section, source.root)
        expect(await approvals.count()).toBe(0)
        await section.getByRole('button', { name: 'Request approval', exact: true }).click()
        await approvals.answer(source.root, 'Cancel')
        await expect(section.getByRole('alert')).toBeVisible()
        await expect(bindings).toHaveCount(0)
        expect(await status()).toMatchObject({ bindings: [], revision: initial.revision })

        const [attached] = await Promise.all([
          quirkyCliResult<LocalModuleResult>(
            profile,
            ['dev', 'attach', '--root', source.root, THEME_MODULE_ID],
            30_000
          ),
          approvals.answer(source.root, 'Approve Source')
        ])
        expect(await approvals.count()).toBe(2)
        if (!attached.bindingId) {
          throw new Error('CLI attach did not return a binding ID')
        }
        return attached.bindingId
      } finally {
        await approvals.restore()
      }
    })

  const binding = section.locator(`[data-local-module-binding="${bindingId}"]`)
  await expect(binding).toContainText(source.root)
  await expect(binding).toContainText(THEME_MODULE_ID)
  await expect.poll(status, { timeout: 20_000 }).toMatchObject({
    instance: initial.instance,
    bindings: [{ id: bindingId, root: source.root, moduleIds: [THEME_MODULE_ID], state: 'active' }]
  })

  const captureOwnership = async (theme: 'light' | 'dark') => {
    const preview = await previewSelection(section, rival.root)
    await expect(preview.getByRole('listitem').filter({ hasText: bindingId })).toContainText(
      THEME_MODULE_ID
    )
    await expect(
      preview.getByRole('button', { name: 'Request approval', exact: true })
    ).toBeDisabled()
    await expect(section.getByText('Current', { exact: true })).toBeVisible()
    await capture(page, section, testInfo, theme)
  }
  await captureOwnership('light')
  await show('Appearance')
  await themeGroup(FIRST_EDIT).getByRole('radio', { name: 'Dark', exact: true }).click()
  await show('Developer')
  await captureOwnership('dark')

  await test.step('Watch a save, then restore the previous local and installed versions', async () => {
    await show('Appearance')
    await expect(themeGroup(FIRST_EDIT)).toBeVisible()
    await source.save(SECOND_EDIT)
    await expect(themeGroup(SECOND_EDIT)).toBeVisible({ timeout: 20_000 })
    await expect(
      themeGroup(SECOND_EDIT).getByRole('radio', { name: 'Dark', exact: true })
    ).toHaveAttribute('aria-checked', 'true')

    await show('Developer')
    await binding.getByRole('button', { name: 'Roll back', exact: true }).click()
    await expect(binding.getByText('Paused', { exact: true })).toBeVisible()
    await show('Appearance')
    await expect(themeGroup(FIRST_EDIT)).toBeVisible()
    await expect(themeGroup(SECOND_EDIT)).toHaveCount(0)

    await show('Developer')
    await section.getByRole('button', { name: 'Reset local modules', exact: true }).click()
    await page
      .getByRole('dialog', { name: 'Reset local modules', exact: true })
      .getByRole('button', { name: 'Reset to installed modules', exact: true })
      .click()
    await expect(bindings).toHaveCount(0)
    expect(await status()).toMatchObject({
      instance: initial.instance,
      enabled: true,
      bindings: []
    })
    await show('Appearance')
    await expect(
      themeGroup('Theme').getByRole('radio', { name: 'Dark', exact: true })
    ).toHaveAttribute('aria-checked', 'true')
    await expect(themeGroup(FIRST_EDIT)).toHaveCount(0)
  })

  expect(navigations).toEqual([])
  expect(
    await electronApp.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().every((window) => !window.isVisible() && !window.isFocused())
    )
  ).toBe(true)
})

test('explains a staged plan and sends only the route the human picks', async ({
  electronApp,
  quirkyPage: page
}, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 1040 })
  const host = await installLocalModulePlanHost(electronApp)
  try {
    const reloadPlan = stagedPlan('a'.repeat(64), 'reload-windows', {
      chains: [
        [PLAN_ENTRY, PLAN_MODULE],
        ['src/renderer/src/components/sidebar/Other.tsx', PLAN_MODULE]
      ],
      windows: ['index', 'popout'],
      stateAtRisk: ['unsaved-draft'],
      alternatives: ['remount']
    })
    await host.setPlan(reloadPlan)

    await page.getByRole('button', { name: 'Account', exact: true }).click()
    await page.getByRole('menuitem', { name: 'Settings', exact: true }).click()
    await page.getByRole('button', { name: 'Developer', exact: true }).click()
    const section = page.getByRole('region', { name: 'Local modules', exact: true })
    const panel = section
      .locator(`[data-local-module-binding="${PLAN_BINDING_ID}"]`)
      .getByRole('region', { name: 'Reload affected windows', exact: true })
    const buttons = () => panel.getByRole('button').allInnerTexts()
    const applyRequests = async () =>
      (await host.commands()).filter((command) => command.action === 'apply')

    await expect(panel).toBeVisible()
    await expect(panel).toContainText('The module is imported by the window entry.')
    await expect(panel).toContainText(`${PLAN_ENTRY} → ${PLAN_MODULE}`)
    await expect(panel).toContainText('Main window, Pop-out windows')
    await expect(panel).toContainText('Unsaved drafts')
    await expect(panel).toContainText('Allow windows to reload')
    await expect
      .poll(async () => (await buttons()).filter((name) => !name.startsWith('Other chains')))
      .toEqual(['Keep current', 'Reload affected windows', 'Apply with reset'])
    await captureTarget(page, panel, testInfo, 'local-modules-plan-reload-windows')

    await host.queue({ error: 'The plan is stale.', blockers: ['source-b'] })
    await panel.getByRole('button', { name: 'Apply with reset', exact: true }).click()
    await expect(panel.getByRole('alert')).toContainText('The plan is stale.')
    await expect(panel.getByRole('alert')).toContainText('source-b')
    expect(await applyRequests()).toEqual([
      { action: 'apply', planId: reloadPlan.id, route: 'remount' }
    ])
    await captureTarget(page, panel, testInfo, 'local-modules-plan-apply-error')

    await host.queue({}, true)
    await panel.getByRole('button', { name: 'Reload affected windows', exact: true }).click()
    await expect(panel).toHaveCount(0)
    expect((await applyRequests()).at(-1)).toEqual({
      action: 'apply',
      planId: reloadPlan.id,
      route: 'reload-windows'
    })

    const remountPlan = stagedPlan('c'.repeat(64), 'remount', {
      stateAtRisk: ['component-state']
    })
    await host.setPlan(remountPlan)
    const remountPanel = section
      .locator(`[data-local-module-binding="${PLAN_BINDING_ID}"]`)
      .getByRole('region', { name: 'Remount affected views', exact: true })
    await expect(remountPanel).toBeVisible()
    await expect(remountPanel).toContainText('Open view state')
    await expect(remountPanel.getByRole('button').allInnerTexts()).resolves.toEqual([
      'Keep current',
      'Apply with reset'
    ])
    await captureTarget(page, remountPanel, testInfo, 'local-modules-plan-remount')

    const applied = (await applyRequests()).length
    await remountPanel.getByRole('button', { name: 'Keep current', exact: true }).click()
    await expect(remountPanel).toHaveCount(0)
    expect((await applyRequests()).length).toBe(applied)
  } finally {
    await host.restore()
  }
})
