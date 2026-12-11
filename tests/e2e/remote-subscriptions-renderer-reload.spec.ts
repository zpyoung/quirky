/// <reference lib="es2024.promise" />

import type { Page } from '@stablyai/playwright-test'
import type {} from '../../src/preload/api-types'
import { decodePairingOffer } from '../../src/shared/pairing'
import { expect, test } from './helpers/quirky-app'
import {
  createRuntimeDesktopPairingOffer,
  launchPairedElectronClient
} from './helpers/paired-electron-client'
import type {} from './helpers/runtime-types'

// Keep the disposable pairing offer outside retained browser traces.
test.use({ trace: 'off', screenshot: 'off' })

type ScratchProbe =
  | { kind: 'subscribe'; selector: string | null; keepOpen?: true }
  | { kind: 'paired-setting' | 'status'; selector: string }
  | { kind: 'hydrated' | 'change-local-setting' }

async function probeScratchRenderer(probe: ScratchProbe): Promise<boolean | string | null> {
  switch (probe.kind) {
    case 'hydrated':
      return window.__store?.getState().workspaceSessionReady === true
    case 'change-local-setting':
      return (await window.api.settings.set({ nestWorkspaces: true })).nestWorkspaces === true
    case 'status': {
      const status = await window.api.runtimeEnvironments.getStatus({
        selector: probe.selector,
        timeoutMs: 1_000
      })
      return status.ok ? 'accepted' : status.error.code
    }
    case 'paired-setting': {
      const owner = await window.api.runtimeEnvironments.resolve({ selector: probe.selector })
      if (!owner.runtimeId) {
        throw new Error('Paired Settings owner is not verified')
      }
      const response = await window.api.runtimeEnvironments.call({
        selector: probe.selector,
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
    }
    case 'subscribe': {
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
        const subscription = probe.selector
          ? await window.api.runtimeEnvironments.subscribe(
              { ...args, selector: probe.selector },
              {
                onResponse,
                onError: ({ code }) => resolve(code),
                onClose: () => resolve('closed')
              }
            )
          : await window.api.runtime.subscribe(args, onResponse)
        const outcome = await promise
        if (!probe.keepOpen || outcome !== 'ready') {
          subscription.unsubscribe()
        }
        return outcome
      } catch (error) {
        if (
          probe.selector &&
          String(error).includes('Remote Quirky runtime rejected the pairing token.')
        ) {
          return 'unauthorized'
        }
        throw error
      } finally {
        clearTimeout(timer)
      }
    }
  }
}

async function attachRecoveredScratchRenderer(page: Page) {
  // Playwright permanently marks its old Page crashed. Attach to the same existing CDP target again.
  const cdp = await page.context().newCDPSession(page)
  return {
    detach: () => cdp.detach(),
    probe: async (probe: ScratchProbe): Promise<boolean | string | null> => {
      const response = await cdp.send('Runtime.evaluate', {
        expression: `(${probeScratchRenderer.toString()})(${JSON.stringify(probe)})`,
        awaitPromise: true,
        returnByValue: true
      })
      const value: unknown = response.result.value
      if (
        response.exceptionDetails ||
        (typeof value !== 'boolean' && typeof value !== 'string' && value !== null)
      ) {
        throw new Error('Recovered scratch renderer did not return a probe receipt')
      }
      return value
    }
  }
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
    const beforeCrash = (probe: ScratchProbe) =>
      page.evaluate<boolean | string | null, ScratchProbe>(probeScratchRenderer, probe)
    expect(await beforeCrash({ kind: 'subscribe', selector: null, keepOpen: true })).toBe('ready')
    expect(await beforeCrash({ kind: 'subscribe', selector: environmentId, keepOpen: true })).toBe(
      'ready'
    )
    expect(await beforeCrash({ kind: 'paired-setting', selector: environmentId })).toBe(false)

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
    const renderer = await attachRecoveredScratchRenderer(page)
    try {
      await expect.poll(() => renderer.probe({ kind: 'hydrated' }), { timeout: 30_000 }).toBe(true)
      expect(await renderer.probe({ kind: 'change-local-setting' })).toBe(true)
      expect(await renderer.probe({ kind: 'subscribe', selector: null })).toBe('ready')
      expect(await renderer.probe({ kind: 'subscribe', selector: environmentId })).toBe('ready')
      expect(await renderer.probe({ kind: 'paired-setting', selector: environmentId })).toBe(false)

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
        .poll(() => renderer.probe({ kind: 'status', selector: environmentId }))
        .toBe('unauthorized')
      expect(await renderer.probe({ kind: 'subscribe', selector: environmentId })).toBe(
        'unauthorized'
      )
      expect(await renderer.probe({ kind: 'subscribe', selector: null })).toBe('ready')
    } finally {
      await renderer.detach()
    }
  } finally {
    await client.dispose()
  }
})
