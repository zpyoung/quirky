/// <reference lib="es2024" />

import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { chromium, type Browser, type ElectronApplication } from '@stablyai/playwright-test'
import type * as Electron from 'electron'
import WebSocket from 'ws'
import { resolveElectronExecutable } from './daemon-generation-runtime-fixture'
import { closeElectronAppForE2E } from './electron-process-shutdown'

export type ElectronTestDriver = Pick<
  ElectronApplication,
  'close' | 'evaluate' | 'firstWindow' | 'process'
>

export type ElectronMainTestDriver = Pick<ElectronTestDriver, 'close' | 'evaluate' | 'process'>

export type ElectronDebugLaunchOptions = {
  args: string[]
  env: NodeJS.ProcessEnv
  executablePath?: string
}

async function waitForDebugEndpoints(
  proc: ChildProcess,
  withBrowser: boolean
): Promise<{ browser?: string; main: string }> {
  if (!proc.stderr) {
    throw new Error('Electron debug endpoints require piped stderr')
  }
  const lines = createInterface({ input: proc.stderr })
  const deadline = setTimeout(() => lines.close(), 30_000)
  let browser: string | undefined
  let main: string | undefined
  try {
    for await (const line of lines) {
      browser ??=
        /^DevTools listening on (ws:\/\/127\.0\.0\.1:\d+\/devtools\/browser\/[\w-]+)$/.exec(
          line
        )?.[1]
      main ??= /^Debugger listening on (ws:\/\/127\.0\.0\.1:\d+\/[\w-]+)$/.exec(line)?.[1]
      if (main && (!withBrowser || browser)) {
        return { browser, main }
      }
    }
    throw new Error('Isolated Electron did not publish the required loopback debug endpoints')
  } finally {
    clearTimeout(deadline)
    lines.close()
    proc.stderr.resume()
  }
}

function mainEvaluator(socket: WebSocket): ElectronTestDriver['evaluate'] {
  let nextId = 0
  return async <R, Arg>(
    fn: ((electron: typeof Electron, arg: Arg) => R | Promise<R>) | string,
    arg?: Arg
  ): Promise<R> => {
    const id = ++nextId
    const expression =
      typeof fn === 'string'
        ? fn
        : `(${fn.toString()})(require('electron'), ${JSON.stringify(arg) ?? 'undefined'})`
    const { promise, resolve, reject } = Promise.withResolvers<R>()
    const finish = () => {
      clearTimeout(timeout)
      socket.off('message', onMessage)
    }
    const onMessage = (message: Buffer): void => {
      const reply: {
        id?: number
        error?: { message: string }
        result?: {
          exceptionDetails?: { text: string; exception?: { description?: string } }
          result?: { value?: unknown }
        }
      } = JSON.parse(message.toString())
      if (reply.id !== id) {
        return
      }
      finish()
      const exception = reply.result?.exceptionDetails
      const failure = reply.error?.message ?? exception?.exception?.description ?? exception?.text
      if (failure) {
        reject(new Error(`Electron main evaluation failed: ${failure}`))
        return
      }
      // SAFETY: this typed fixture callback is evaluated verbatim; CDP returns its JSON value.
      resolve(reply.result?.result?.value as R)
    }
    const timeout = setTimeout(() => {
      finish()
      reject(new Error('Timed out waiting for isolated Electron main evaluation'))
    }, 10_000)
    socket.on('message', onMessage)
    socket.send(
      JSON.stringify({
        id,
        method: 'Runtime.evaluate',
        params: { expression, includeCommandLineAPI: true, awaitPromise: true, returnByValue: true }
      }),
      (error) => {
        if (error) {
          finish()
          reject(error)
        }
      }
    )
    return promise
  }
}

async function launchElectronDebugSession(
  options: ElectronDebugLaunchOptions,
  withBrowser: boolean
): Promise<{ driver: ElectronMainTestDriver; browserEndpoint?: string }> {
  const launch: SpawnOptions = { env: options.env, stdio: 'pipe' }
  const proc = spawn(
    options.executablePath ?? resolveElectronExecutable(process.cwd()),
    [
      '--inspect=127.0.0.1:0',
      ...(withBrowser ? ['--remote-debugging-port=0'] : []),
      ...options.args
    ],
    launch
  )
  if (withBrowser) {
    proc.stdout?.resume()
  }
  const child = () => proc
  let socket: WebSocket | undefined
  try {
    const [, endpoints] = await Promise.all([
      once(proc, 'spawn'),
      waitForDebugEndpoints(proc, withBrowser)
    ])
    const inspector = new WebSocket(endpoints.main, { handshakeTimeout: 10_000 })
    socket = inspector
    await once(inspector, 'open')
    const evaluate = mainEvaluator(inspector)
    return {
      browserEndpoint: endpoints.browser,
      driver: {
        evaluate,
        process: child,
        close: async () => {
          try {
            await evaluate(({ app }) => {
              setImmediate(() => app.quit())
            })
          } finally {
            inspector.close()
          }
        }
      }
    }
  } catch (error) {
    socket?.close()
    await closeElectronAppForE2E({ process: child, close: () => Promise.reject(error) })
    throw error
  }
}

// Do not attach an external Page handler that can auto-dismiss the native dialog under test.
export async function launchElectronMainOnly(
  options: ElectronDebugLaunchOptions
): Promise<ElectronMainTestDriver> {
  return (await launchElectronDebugSession(options, false)).driver
}

// Playwright's Electron launcher emulates focus on every CDP page, taking a native capture lease.
export async function launchElectronWithoutFocusEmulation(
  options: ElectronDebugLaunchOptions
): Promise<ElectronTestDriver> {
  const { driver, browserEndpoint } = await launchElectronDebugSession(options, true)
  let browser: Browser | undefined
  try {
    if (!browserEndpoint) {
      throw new Error('Isolated Electron did not publish its renderer debug endpoint')
    }
    browser = await chromium.connectOverCDP(browserEndpoint, {
      noDefaults: true,
      timeout: 30_000
    })
    const [context] = browser.contexts()
    if (!context) {
      throw new Error('Isolated Electron did not expose its default renderer context')
    }
    return {
      ...driver,
      firstWindow: async (options) => context.pages()[0] ?? context.waitForEvent('page', options),
      close: async () => {
        try {
          await driver.close()
        } finally {
          await browser?.close()
        }
      }
    }
  } catch (error) {
    await browser?.close()
    await closeElectronAppForE2E(driver)
    throw error
  }
}
