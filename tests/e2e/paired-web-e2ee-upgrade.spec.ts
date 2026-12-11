/// <reference lib="es2024.promise" />

import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { resolve } from 'node:path'
import { chromium, expect, test, type Browser } from '@stablyai/playwright-test'
import { WebSocketServer } from 'ws'
import { E2EEChannel } from '../../src/main/runtime/rpc/e2ee-channel'
import { createStaticWebClientHandler } from '../../src/main/runtime/rpc/static-web-client-handler'
import type {} from '../../src/preload/api-types'
import { E2EE_V2_TOKEN_CAPABILITIES_RUNTIME_CAPABILITY } from '../../src/shared/device-key-capability'
import { generateKeyPair, publicKeyToBase64 } from '../../src/shared/e2ee-crypto'
import { encodePairingOffer } from '../../src/shared/pairing'
import { RUNTIME_PROTOCOL_VERSION } from '../../src/shared/protocol-version'

const runtimeId = 'scratch-web-e2ee-host'
const host = '127.0.0.1'

test('explains a sealed v2 requirement and retries only the original pairing', async () => {
  test.skip(
    process.env.QUIRKY_E2E_WEB_E2EE_UPGRADE !== '1',
    'Requires a built hosted web shell and headless Chromium'
  )
  const web = createServer(createStaticWebClientHandler(resolve('out/web')))
  const sockets = new WebSocketServer({ server: web })
  const key = generateKeyPair()
  const publicKeyB64 = publicKeyToBase64(key.publicKey)
  const token = randomUUID()
  const refusals: string[] = []
  const requests: string[] = []
  let phase: 'v2-required' | 'compatible' | 'revoked' = 'v2-required'
  let browser: Browser | undefined

  sockets.on('connection', (socket) => {
    const channel = new E2EEChannel(socket, {
      serverSecretKey: key.secretKey,
      resolveAuthenticatedDevice: (presentedToken) =>
        presentedToken === token && phase !== 'revoked'
          ? {
              deviceId: 'scratch-device',
              scope: 'runtime',
              clientId: 'scratch-client',
              callerFingerprint: 'scratch-fingerprint',
              credentialRevision: 0,
              deviceToken: token,
              requiresE2EEV2: true
            }
          : null,
      onReady: (authenticated) => {
        authenticated.onMessage((plaintext, reply) => {
          const request: { id: string; method: string } = JSON.parse(plaintext)
          requests.push(request.method)
          const envelope = { id: request.id, _meta: { runtimeId } }
          reply(
            JSON.stringify(
              request.method === 'status.get'
                ? {
                    ...envelope,
                    ok: true,
                    result: {
                      runtimeId,
                      protocolVersion: RUNTIME_PROTOCOL_VERSION,
                      capabilities: [E2EE_V2_TOKEN_CAPABILITIES_RUNTIME_CAPABILITY]
                    }
                  }
                : {
                    ...envelope,
                    ok: false,
                    error: { code: 'method_not_found', message: 'Status-only fixture' }
                  }
            )
          )
        })
      },
      onError: (code, reason) => {
        refusals.push(reason)
        socket.close(code, reason)
      }
    })
    socket.once('close', () => channel.destroy())
    let firstFrame = true
    socket.on('message', (data, isBinary) => {
      const frame = data.toString()
      if (firstFrame) {
        firstFrame = false
        // Simulate a peer that refuses the v2 hello; the production channel still issues the sealed refusal.
        if (phase === 'v2-required' && !isBinary && JSON.parse(frame).v === 2) {
          socket.close(4001, 'Unsupported fixture hello')
          return
        }
      }
      if (!isBinary) {
        channel.handleRawMessage(frame)
      }
    })
  })

  try {
    web.listen(0, host)
    await once(web, 'listening')
    const address = web.address()
    if (!address || typeof address === 'string') {
      throw new Error('Scratch web server did not bind')
    }
    const origin = `http://${host}:${address.port}`
    const endpoint = `ws://${host}:${address.port}`
    const offer = encodePairingOffer({
      v: 2,
      endpoint,
      deviceToken: token,
      publicKeyB64,
      scope: 'runtime'
    })
    const code = new URL(offer).searchParams.get('code')
    browser = await chromium.launch({ headless: true })
    const context = await browser.newContext({
      locale: 'en-US',
      serviceWorkers: 'block',
      storageState: {
        cookies: [],
        origins: [
          {
            origin,
            localStorage: [
              { name: 'quirky.web.e2eeV2Hosts.v1', value: JSON.stringify([publicKeyB64]) }
            ]
          }
        ]
      }
    })
    await context.route('**/*', (route) =>
      new URL(route.request().url()).origin === origin ? route.continue() : route.abort()
    )
    const page = await context.newPage()
    await page.goto(`${origin}/web-index.html#pairing=${code}`)
    const retry = page.getByRole('button', { name: 'Try again', exact: true })
    const guidance = page.getByText(/This server requires end-to-end encryption v2/)
    await expect(guidance).toBeVisible()
    await expect(retry).toBeVisible()
    await expect(page).toHaveURL(`${origin}/web-index.html`)
    const getStatus = () =>
      page.evaluate(() => window.api.runtimeEnvironments.getStatus({ selector: 'active' }))
    const original = await page.evaluate(async () => {
      const { id, pairingRevision } = await window.api.runtimeEnvironments.resolve({
        selector: 'active'
      })
      return { id, pairingRevision }
    })
    expect(await getStatus()).toMatchObject({
      ok: false,
      error: {
        code: 'protocol_version_mismatch',
        message: expect.stringContaining('Reload this page')
      }
    })
    expect(refusals).toContain('E2EE v2 required')
    expect(requests).toEqual([])
    await page.screenshot({ path: test.info().outputPath('paired-web-e2ee-upgrade.png') })

    phase = 'compatible'
    await retry.click()
    await page.waitForFunction(() => Boolean(window.api?.runtimeEnvironments))
    await expect.poll(getStatus).toMatchObject({ ok: true, _meta: { runtimeId } })
    await expect(guidance).toHaveCount(0)
    const current = await page.evaluate(async () => {
      const { id, pairingRevision } = await window.api.runtimeEnvironments.resolve({
        selector: 'active'
      })
      return { id, pairingRevision }
    })
    expect(current).toEqual(original)

    phase = 'revoked'
    await page.reload()
    await expect(page.getByText(/Unauthorized\. This pairing link/)).toBeVisible()
    await expect(guidance).toHaveCount(0)
    expect(await getStatus()).toMatchObject({ ok: false, error: { code: 'unauthorized' } })
    expect(refusals).toContain('Unauthorized')
  } finally {
    await browser?.close()
    for (const socket of sockets.clients) {
      socket.terminate()
    }
    const socketsClosed = Promise.withResolvers<void>()
    const webClosed = Promise.withResolvers<void>()
    sockets.close(() => socketsClosed.resolve())
    web.close(() => webClosed.resolve())
    await Promise.all([socketsClosed.promise, webClosed.promise])
  }
})
