import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { ElectronApplication, Page, TestInfo } from '@stablyai/playwright-test'
import { AGENT_CLI_UPDATE_RUNTIME_CAPABILITY } from '../../src/shared/agent-cli-update'
import type { PublicKnownRuntimeEnvironment } from '../../src/shared/runtime-environments'
import { createCompatibleRuntimeStatusResponse } from '../../src/renderer/src/runtime/runtime-compatibility-test-fixture'
import { expect, test } from './helpers/quirky-app'

const owner = 'Studio fixture'
const replacement = 'Replacement fixture'
const oldStatus = createCompatibleRuntimeStatusResponse('fixture-v1')
const newStatus = createCompatibleRuntimeStatusResponse('fixture-v2')
for (const { result } of [oldStatus, newStatus]) {
  result.capabilities = [AGENT_CLI_UPDATE_RUNTIME_CAPABILITY]
}

function environment(
  name: string,
  runtimeId: string,
  revision: number
): PublicKnownRuntimeEnvironment {
  return {
    id: 'fixture-host',
    name,
    runtimeId,
    pairingRevision: revision,
    createdAt: 1,
    updatedAt: revision,
    lastUsedAt: null,
    preferredEndpointId: 'fixture',
    endpoints: []
  }
}

async function installUpdaterFixture(app: ElectronApplication): Promise<void> {
  await app.evaluate(
    ({ ipcMain }, statuses) => {
      if (!('_invokeHandlers' in ipcMain) || !(ipcMain._invokeHandlers instanceof Map)) {
        throw new Error('Missing Electron invoke registry')
      }
      const original = ipcMain._invokeHandlers.get('runtime:call')
      if (typeof original !== 'function') {
        throw new Error('Missing local runtime RPC handler')
      }
      const offer = {
        agent: 'grok',
        installedVersion: '1.0.0',
        latestVersion: '2.0.0',
        action: { kind: 'update' }
      }
      const attempts: string[] = []
      let localAttempt = 0
      const held = Promise.withResolvers<void>()
      ipcMain.on(
        'fixture:agent-cli-update',
        (release: boolean, reply: (value: string[]) => void) => {
          if (release) {
            held.resolve()
          }
          reply(attempts)
        }
      )

      ipcMain.removeHandler('runtime:call')
      ipcMain.handle(
        'runtime:call',
        async (event, args: { method: string; params?: { agent?: string } }) => {
          const reply = (result: unknown) => ({ id: args.method, ok: true, result })
          if (args.method === 'agentCliUpdate.check') {
            return reply({ updates: localAttempt < 5 ? [offer] : [], updating: null })
          }
          if (args.method !== 'agentCliUpdate.run') {
            return original(event, args)
          }
          attempts.push(`local:${args.params?.agent}`)
          localAttempt++
          if (localAttempt === 2) {
            await held.promise
          }
          return reply(localAttempt === 5 ? { ok: true } : { ok: false, reason: 'failed' })
        }
      )

      ipcMain.removeHandler('runtimeEnvironments:call')
      ipcMain.handle(
        'runtimeEnvironments:call',
        (
          _event,
          args: {
            method: string
            params?: { agent?: string }
            expectedEnvironmentPairingRevision?: number
            expectedEnvironmentRuntimeId?: string
          }
        ) => {
          const status = args.expectedEnvironmentPairingRevision === 2 ? statuses.new : statuses.old
          if (args.method === 'status.get') {
            return status
          }
          const runtimeId = status.result.runtimeId
          const reply = (result: unknown) => ({
            id: args.method,
            ok: true,
            _meta: { runtimeId },
            result
          })
          if (args.method === 'agentCliUpdate.check') {
            if (args.expectedEnvironmentRuntimeId !== runtimeId) {
              throw new Error('Unexpected fixture read owner')
            }
            return reply({ updates: [offer], updating: null })
          }
          if (args.method === 'agentCliUpdate.run') {
            attempts.push(`${args.expectedEnvironmentRuntimeId}:${args.params?.agent}`)
            return reply({ ok: false, reason: 'failed' })
          }
          return {
            id: args.method,
            ok: false,
            error: { code: 'method_not_found', message: 'Inert fixture' }
          }
        }
      )
    },
    { old: oldStatus, new: newStatus }
  )
}

function updaterAttempts(app: ElectronApplication, release = false): Promise<string[]> {
  return app.evaluate(({ ipcMain }, release) => {
    let attempts: string[] = []
    ipcMain.emit('fixture:agent-cli-update', release, (value: string[]) => {
      attempts = value
    })
    return attempts
  }, release)
}

function statusButton(page: Page) {
  return page.getByRole('button', { name: 'Agent CLI updates', exact: true })
}

function statusPopover(page: Page) {
  return page.getByRole('dialog', { name: 'Agent CLI updates' })
}

function errorToast(page: Page, host = 'This computer') {
  return page
    .locator('[data-sonner-toast]')
    .filter({ hasText: `Grok update did not finish on ${host}` })
}

async function capture(page: Page, info: TestInfo, name: string): Promise<void> {
  await page.evaluate(() => {
    const { promise, resolve } = Promise.withResolvers<void>()
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
    return promise
  })
  const cdp = await page.context().newCDPSession(page)
  try {
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' })
    const file = info.outputPath('appearance-screenshots', `agent-cli-update-${name}.png`)
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(file, Buffer.from(data, 'base64'))
  } finally {
    await cdp.detach()
  }
}

test.use({ seedTestRepo: false, quirkyAppExtraEnv: { USER: 'quirky-e2e-no-agent-login' } })

test('keeps the desktop Retry actionable after the toast lifetime and retires each attempt', async ({
  electronApp,
  quirkyPage: page
}, info) => {
  const window = await electronApp.browserWindow(page)
  expect(await window.evaluate((w) => w.isVisible() || w.isFocused())).toBe(false)
  await installUpdaterFixture(electronApp)
  await page.evaluate(() => window.__store!.getState().setStatusBarVisible(true))
  const trigger = statusButton(page)
  const popover = statusPopover(page)
  const failure = errorToast(page)
  const retry = failure.getByRole('button', { name: 'Retry', exact: true })
  await expect(trigger).toBeVisible({ timeout: 25_000 })
  await page.clock.install()
  await trigger.click()
  await popover.getByRole('button', { name: 'Update', exact: true }).click()
  await expect(retry).toBeVisible()
  await expect(popover.getByRole('button', { name: 'Retry', exact: true })).toBeVisible()
  await page.clock.fastForward(30_000)
  await expect(failure).toHaveCSS('opacity', '1')
  await capture(page, info, 'retry-and-popover')

  await retry.dblclick()
  await expect(failure).toHaveCount(0)
  await expect.poll(() => updaterAttempts(electronApp)).toEqual(['local:grok', 'local:grok'])
  await updaterAttempts(electronApp, true)

  await expect(retry).toBeVisible()
  if (await popover.isVisible()) {
    await trigger.click()
  }
  await page.clock.fastForward(30_000)
  await page.keyboard.press('Alt+KeyT')
  await expect(page.locator('[data-sonner-toaster][data-y-position="top"]')).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(failure).toBeFocused()
  const close = failure.getByRole('button', { name: 'Close toast', exact: true })
  await page.keyboard.press('Tab')
  await expect(close).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(retry).toBeFocused()
  await expect(failure).toHaveCSS('opacity', '1')
  await capture(page, info, 'keyboard-retry')
  const keyboardToast = await failure.elementHandle()
  await page.keyboard.press('Enter')
  await expect.poll(() => updaterAttempts(electronApp)).toEqual(Array(3).fill('local:grok'))
  await keyboardToast.waitForElementState('hidden')
  await expect(close).toBeVisible()
  await close.click()
  await expect(failure).toHaveCount(0)
  expect(await updaterAttempts(electronApp)).toEqual(Array(3).fill('local:grok'))

  await trigger.click()
  const rowRetry = popover.getByRole('button', { name: 'Retry', exact: true })
  await rowRetry.click()
  await expect(retry).toBeVisible()
  await rowRetry.click()
  const success = page
    .locator('[data-sonner-toast]')
    .filter({ hasText: 'Grok is up to date on This computer' })
  await expect(success).toHaveCSS('opacity', '1')
  await expect(failure).toHaveCount(0)
  await expect(popover.getByText('No agent CLI updates available.')).toBeVisible()
  expect(await updaterAttempts(electronApp)).toEqual(Array(5).fill('local:grok'))
  expect(await window.evaluate((w) => w.isVisible() || w.isFocused())).toBe(false)
  await capture(page, info, 'resolved')
})

test('retires an old retry when the saved host is replaced under the same id', async ({
  electronApp,
  quirkyPage: page
}, info) => {
  const window = await electronApp.browserWindow(page)
  expect(await window.evaluate((w) => w.isVisible() || w.isFocused())).toBe(false)
  await installUpdaterFixture(electronApp)
  await page.evaluate(() => window.__store!.getState().setStatusBarVisible(true))
  const seedHost = async (name: string, status: typeof oldStatus, revision: number) => {
    await page.evaluate(
      ({ host, status }) => {
        const state = window.__store!.getState()
        state.setRuntimeEnvironments([host])
        state.setRuntimeEnvironmentStatus(host.id, { checkedAt: Date.now(), status })
      },
      { host: environment(name, status.result.runtimeId, revision), status: status.result }
    )
  }
  const trigger = statusButton(page)
  await expect(trigger).toBeVisible({ timeout: 25_000 })
  await seedHost(owner, oldStatus, 1)
  await trigger.click()
  const popover = statusPopover(page)
  const hostSection = (name: string) =>
    popover.locator('section').filter({ has: page.getByRole('heading', { name, exact: true }) })
  const update = (name: string) =>
    hostSection(name).getByRole('button', { name: 'Update', exact: true })
  await update(owner).click()
  const failure = errorToast(page, owner)
  const retry = failure.getByRole('button', { name: 'Retry', exact: true })
  await expect(retry).toBeVisible()
  const hit = await retry.boundingBox()
  if (!hit) {
    throw new Error('Retry has no pointer target')
  }
  await seedHost(replacement, newStatus, 2)
  await page.mouse.click(hit.x + hit.width / 2, hit.y + hit.height / 2)
  await expect(failure).toHaveCount(0)
  if (!(await popover.isVisible())) {
    await trigger.click()
  }
  await expect(update(replacement)).toBeEnabled()
  await expect(update('This computer')).toBeEnabled()
  expect(await updaterAttempts(electronApp)).toEqual(['fixture-v1:grok'])
  expect(await window.evaluate((w) => w.isVisible() || w.isFocused())).toBe(false)
  await capture(page, info, 'replacement')
})
