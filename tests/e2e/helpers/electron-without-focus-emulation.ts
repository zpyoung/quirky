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

async function waitForDebugEndpoints(
  proc: ChildProcess
): Promise<{ browser: string; main: string }> {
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
      if (browser && main) {
        return { browser, main }
      }
    }
    throw new Error('Isolated Electron did not publish both loopback debug endpoints')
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

// Playwright's Electron launcher emulates focus on every CDP page, taking a native capture lease.
export async function launchElectronWithoutFocusEmulation(options: {
  args: string[]
  env: NodeJS.ProcessEnv
}): Promise<ElectronTestDriver> {
  const launch: SpawnOptions = { env: options.env, stdio: 'pipe' }
  const proc = spawn(
    resolveElectronExecutable(process.cwd()),
    ['--inspect=127.0.0.1:0', '--remote-debugging-port=0', ...options.args],
    launch
  )
  proc.stdout?.resume()
  const spawned = once(proc, 'spawn')
  const child = () => proc
  let browser: Browser | undefined
  let socket: WebSocket | undefined
  try {
    const [, endpoints] = await Promise.all([spawned, waitForDebugEndpoints(proc)])
    socket = new WebSocket(endpoints.main, { handshakeTimeout: 10_000 })
    await once(socket, 'open')
    const evaluate = mainEvaluator(socket)
    browser = await chromium.connectOverCDP(endpoints.browser, {
      noDefaults: true,
      timeout: 30_000
    })
    const [context] = browser.contexts()
    if (!context) {
      throw new Error('Isolated Electron did not expose its default renderer context')
    }
    return {
      evaluate,
      process: child,
      firstWindow: async (options) => context.pages()[0] ?? context.waitForEvent('page', options),
      close: async () => {
        try {
          await evaluate(({ app }) => {
            setImmediate(() => app.quit())
          })
        } finally {
          socket?.close()
          await browser?.close()
        }
      }
    }
  } catch (error) {
    socket?.close()
    await browser?.close()
    await closeElectronAppForE2E({ process: child, close: () => Promise.reject(error) })
    throw error
  }
}
