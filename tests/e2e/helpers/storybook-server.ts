import { cp } from 'node:fs/promises'
import path from 'node:path'
import { runProcess } from '@quirky/process-host'
import { expect, test as base } from '@stablyai/playwright-test'
import { reserveLocalPort } from './reserve-local-port'

export const test = base.extend<{ storybookOrigin: string }>({
  storybookOrigin: async ({ request }, runTest, testInfo) => {
    // CoLab saves comments to the collection, so keep each spec run off the tracked copy.
    const collectionDir = testInfo.outputPath('collections')
    await cp('config/storybook/collections', collectionDir, { recursive: true })
    const { port, release } = await reserveLocalPort()
    await release()
    const origin = `http://127.0.0.1:${port}`
    const stop = new AbortController()
    const server = runProcess(
      {
        program: path.resolve('node_modules', '.bin', 'storybook'),
        args: [
          'dev',
          '--ci',
          '--config-dir',
          'config/storybook',
          '--host',
          '127.0.0.1',
          '--port',
          String(port),
          '--exact-port'
        ],
        env: {
          ...process.env,
          STORYBOOK_DISABLE_TELEMETRY: '1',
          STORYBOOK_COLAB_DIR: collectionDir
        },
        timeoutMs: null,
        signal: stop.signal,
        terminationBarrier: true
      },
      'tail'
    ).then(
      ({ code, signal, stdout, stderr }) =>
        `Exit code: ${code}; signal: ${signal}\n${stdout}\n${stderr}`,
      String
    )

    let startupFailed = true
    try {
      await expect
        .poll(
          async () => {
            try {
              return (await request.get(`${origin}/index.json`, { timeout: 1_000 })).status()
            } catch {
              return 0
            }
          },
          { message: 'Storybook serves its story index', timeout: 60_000 }
        )
        .toBe(200)
      startupFailed = false
      await runTest(origin)
    } finally {
      stop.abort()
      const output = await server
      if (startupFailed || testInfo.status !== testInfo.expectedStatus) {
        await testInfo.attach('storybook-server', { body: output, contentType: 'text/plain' })
      }
    }
  }
})
