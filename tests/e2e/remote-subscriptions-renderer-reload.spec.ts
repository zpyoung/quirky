/// <reference lib="es2024.promise" />

import type { Page } from '@stablyai/playwright-test'
import type {} from '../../src/preload/api-types'
import { decodePairingOffer } from '../../src/shared/pairing'
import { expect, test } from './helpers/quirky-app'
import {
  createRuntimeDesktopPairingOffer,
  launchPairedElectronClient
} from './helpers/paired-electron-client'

// Keep the disposable pairing offer outside retained browser traces.
test.use({ trace: 'off', screenshot: 'off' })

async function subscriptionOutcome(
  page: Page,
  selector: string | null,
  keepOpen = false
): Promise<string> {
  return page.evaluate(
    async ({ selector, keepOpen }) => {
      const { promise, resolve } = Promise.withResolvers<string>()
      const timer = setTimeout(() => resolve('timed-out'), 10_000)
      const onResponse: Parameters<typeof window.api.runtime.subscribe>[1] = (response) => {
        if (!response.ok) {
          resolve(response.error.code)
        } else if (
          response.result &&
          typeof response.result === 'object' &&
          'type' in response.result &&
          response.result.type === 'ready'
        ) {
          resolve('ready')
        }
      }
      const args = { method: 'runtime.clientEvents.subscribe', params: null }
      try {
        const subscription = selector
          ? await window.api.runtimeEnvironments.subscribe(
              { ...args, selector },
              {
                onResponse,
                onError: ({ code }) => resolve(code),
                onClose: () => resolve('closed')
              }
            )
          : await window.api.runtime.subscribe(args, onResponse)
        const outcome = await promise
        if (!keepOpen || outcome !== 'ready') {
          subscription.unsubscribe()
        }
        return outcome
      } catch (error) {
        if (
          selector &&
          String(error).includes('Remote Quirky runtime rejected the pairing token.')
        ) {
          return 'unauthorized'
        }
        throw error
      } finally {
        clearTimeout(timer)
      }
    },
    { selector, keepOpen }
  )
}

async function readPairedNesting(page: Page, selector: string): Promise<boolean | null> {
  return page.evaluate(async (selector) => {
    const owner = await window.api.runtimeEnvironments.resolve({ selector })
    if (!owner.runtimeId) {
      throw new Error('Paired Settings owner is not verified')
    }
    const response = await window.api.runtimeEnvironments.call({
      selector,
      method: 'settings.get',
      expectedEnvironmentPairingRevision: owner.pairingRevision ?? owner.createdAt,
      expectedEnvironmentRuntimeId: owner.runtimeId
    })
    if (!response.ok) {
      throw new Error(`Paired Settings read failed: ${response.error.code}`)
    }
    const result = response.result
    if (!result || typeof result !== 'object' || !('settings' in result)) {
      return null
    }
    const settings = result.settings
    return settings &&
      typeof settings === 'object' &&
      'nestWorkspaces' in settings &&
      typeof settings.nestWorkspaces === 'boolean'
      ? settings.nestWorkspaces
      : null
  }, selector)
}

test('a hidden paired desktop reopens authorized streams after its renderer crashes', async ({
  quirkyPage: hostPage
}, testInfo) => {
  test.setTimeout(180_000)
  const offer = await createRuntimeDesktopPairingOffer(hostPage)
  expect(new URL(decodePairingOffer(offer.pairingUrl).endpoint).hostname).toBe('127.0.0.1')
  await hostPage.evaluate(async () => {
    await window.api.settings.set({ nestWorkspaces: false })
  })
  const client = await launchPairedElectronClient(offer, testInfo, 'Scratch loopback owner')
  try {
    const { app, environmentId, page } = client
    expect(await subscriptionOutcome(page, null, true)).toBe('ready')
    expect(await subscriptionOutcome(page, environmentId, true)).toBe('ready')
    expect(await readPairedNesting(page, environmentId)).toBe(false)

    const recovered = await app.evaluate(async ({ BrowserWindow }) => {
      const [window, another] = BrowserWindow.getAllWindows()
      if (!window || another || window.isVisible()) {
        throw new Error('Expected exactly one hidden scratch window')
      }
      const contents = window.webContents
      const { processId, frameToken } = contents.mainFrame
      const crashed = Promise.withResolvers<void>()
      const reloaded = Promise.withResolvers<void>()
      contents.once('render-process-gone', () => crashed.resolve())
      contents.once('did-finish-load', () => reloaded.resolve())
      contents.forcefullyCrashRenderer()
      await Promise.all([crashed.promise, reloaded.promise])
      const current = contents.mainFrame
      return (
        !window.isVisible() &&
        window.webContents === contents &&
        (current.processId !== processId || current.frameToken !== frameToken)
      )
    })
    expect(recovered).toBe(true)
    await page.waitForFunction(
      () => window.__store?.getState().workspaceSessionReady === true,
      null,
      {
        timeout: 30_000,
        polling: 100
      }
    )
    await page.evaluate(async () => {
      await window.api.settings.set({ nestWorkspaces: true })
    })
    expect(await subscriptionOutcome(page, null)).toBe('ready')
    expect(await subscriptionOutcome(page, environmentId)).toBe('ready')
    expect(await readPairedNesting(page, environmentId)).toBe(false)

    const revoked = await hostPage.evaluate(async () => {
      const { grants } = await window.api.mobile.listRuntimeAccessGrants()
      const [grant, another] = grants
      if (!grant || another) {
        throw new Error('Expected only the scratch runtime grant')
      }
      return (await window.api.mobile.revokeRuntimeAccess({ deviceId: grant.deviceId })).revoked
    })
    expect(revoked).toBe(true)
    await expect
      .poll(() =>
        page.evaluate(async (selector) => {
          const status = await window.api.runtimeEnvironments.getStatus({
            selector,
            timeoutMs: 1_000
          })
          return status.ok ? 'accepted' : status.error.code
        }, environmentId)
      )
      .toBe('unauthorized')
    expect(await subscriptionOutcome(page, environmentId)).toBe('unauthorized')
    expect(await subscriptionOutcome(page, null)).toBe('ready')
  } finally {
    await client.dispose()
  }
})
