import { join } from 'node:path'
import { withCliRuntimeOnPath } from '../../shared/node-cli-command-resolution'
import { CODEX_LOGIN_CANCELLED_MESSAGE } from '../../shared/codex-auth-errors'
import { resolveCodexCommand } from '../codex-cli/command'
import { parseCodexLoginAuthUrl } from './codex-login-auth-url'
import { loginAuthChanged, readLoginAuthSnapshot } from './codex-login-auth-snapshot'
import {
  CODEX_DEVICE_AUTH_TIMEOUT_MS,
  parseCodexDeviceAuthPrompt
} from './codex-device-auth-prompt'
import type { HostAccountSignInChannel } from '../../shared/host-account-sign-in'

// Why: matches Claude's window. Signing in through a copied link — a second
// browser, a password manager, an incognito window — routinely outlasts two
// minutes, and the old 120s deadline failed those users mid-flow.
const LOGIN_TIMEOUT_MS = 180_000
const MAX_LOGIN_OUTPUT_CHARS = 4_000

type LoginOutputStream = {
  on(event: 'data', listener: (chunk: Buffer) => void): unknown
  off(event: 'data', listener: (chunk: Buffer) => void): unknown
}

export type CodexLoginChild = {
  stdout: LoginOutputStream | null
  stderr: LoginOutputStream | null
  pid?: number
  exitCode: number | null
  signalCode: string | null
  kill(): boolean
  on(event: 'error', listener: (error: Error) => void): unknown
  on(event: 'close', listener: (code: number | null) => void): unknown
  off(event: 'error', listener: (error: Error) => void): unknown
  off(event: 'close', listener: (code: number | null) => void): unknown
}

export type CodexLoginSpawnRequest = {
  command: string
  args: string[]
  env: NodeJS.ProcessEnv
  stdio: ['ignore', 'pipe', 'pipe']
}

type CodexLoginSessionDependencies = {
  spawn: (request: CodexLoginSpawnRequest) => CodexLoginChild
  killProcessTree: (child: CodexLoginChild) => void
  /** Registers the handle that abandons this login; the caller clears it. */
  setCancel: (cancel: () => boolean) => void
  /** The browser link codex printed, published as soon as it is complete. */
  onAuthUrl: (url: string) => void
  deviceAuth?: Pick<HostAccountSignInChannel, 'onPrompt'>
}

type LoginCancellation = {
  isCancelled: () => boolean
  setSpawnedCancel: (cancel: () => boolean) => void
}

export async function runCodexLoginSession(
  managedHomePath: string,
  dependencies: CodexLoginSessionDependencies
): Promise<void> {
  let cancelSpawnedLogin: (() => boolean) | null = null
  let cancelled = false
  dependencies.setCancel(() => {
    // Why: only an accepted cancel latches. A spawned login that refuses —
    // because it already authenticated — must stay cancellable, or the Cancel
    // button and the next add both go dead for the rest of the deadline.
    if (cancelled || cancelSpawnedLogin?.() === false) {
      return false
    }
    // A cancel before the spawn has no tree to kill; the pre-spawn probe reads
    // this flag instead of opening a browser nobody is waiting for.
    cancelled = true
    return true
  })
  await runCodexLoginProcess(managedHomePath, dependencies, {
    isCancelled: () => cancelled,
    setSpawnedCancel: (cancel) => {
      cancelSpawnedLogin = cancel
    }
  })
}

async function runCodexLoginProcess(
  managedHomePath: string,
  dependencies: CodexLoginSessionDependencies,
  cancellation: LoginCancellation
): Promise<void> {
  // Why: reauthentication starts with an existing auth.json. Only new auth
  // bytes prove this login completed.
  const initialAuthSnapshot = readLoginAuthSnapshot(join(managedHomePath, 'auth.json'))
  if (cancellation.isCancelled()) {
    throw new Error(CODEX_LOGIN_CANCELLED_MESSAGE)
  }

  await new Promise<void>((resolvePromise, rejectPromise) => {
    const deviceAuth = dependencies.deviceAuth
    const spawnConfig = createHostLoginSpawn(managedHomePath, deviceAuth !== undefined)
    const child = dependencies.spawn({
      command: spawnConfig.command,
      args: spawnConfig.args,
      env: spawnConfig.env,
      stdio: ['ignore', 'pipe', 'pipe']
    })

    let settled = false
    let output = ''
    const appendOutput = (chunk: Buffer): void => {
      output = `${output}${chunk.toString()}`
      if (output.length > MAX_LOGIN_OUTPUT_CHARS) {
        output = output.slice(-MAX_LOGIN_OUTPUT_CHARS)
      }
    }

    // Why its own buffer: a stderr chunk interleaved between two halves of the
    // link would end the match early, and the published link never changes.
    let stdoutText = ''
    let publishedAuthUrl = false
    const publishAuthUrl = (chunk: Buffer): void => {
      if (publishedAuthUrl) {
        return
      }
      stdoutText = `${stdoutText}${chunk.toString()}`.slice(-MAX_LOGIN_OUTPUT_CHARS)
      if (deviceAuth) {
        const prompt = parseCodexDeviceAuthPrompt(stdoutText)
        if (prompt) {
          publishedAuthUrl = true
          deviceAuth.onPrompt(prompt)
        }
        return
      }
      const authUrl = parseCodexLoginAuthUrl(stdoutText)
      if (authUrl) {
        publishedAuthUrl = true
        dependencies.onAuthUrl(authUrl)
      }
    }

    let timeout: ReturnType<typeof setTimeout> | null = null
    const authJsonPath = join(managedHomePath, 'auth.json')
    const cleanupListeners = (): void => {
      if (timeout) {
        clearTimeout(timeout)
        timeout = null
      }
      child.stdout?.off('data', appendOutput)
      child.stdout?.off('data', publishAuthUrl)
      child.stderr?.off('data', appendOutput)
      child.off('error', onError)
      child.off('close', onClose)
    }

    const settle = (callback: () => void): void => {
      if (settled) {
        return
      }
      settled = true
      cleanupListeners()
      callback()
    }

    cancellation.setSpawnedCancel(() => {
      // Why: once codex has written new credential bytes the sign-in already
      // succeeded, and rejecting here would send the caller's rollback at the
      // home it just authenticated. Nothing left to cancel — let it settle.
      const alreadyAuthenticated = loginAuthChanged(
        initialAuthSnapshot,
        readLoginAuthSnapshot(authJsonPath)
      )
      if (settled || alreadyAuthenticated) {
        return false
      }
      dependencies.killProcessTree(child)
      settle(() => rejectPromise(new Error(CODEX_LOGIN_CANCELLED_MESSAGE)))
      return true
    })

    const timeoutError = new Error('Codex sign-in took too long to finish. Please try again.')
    timeout = setTimeout(
      () => {
        dependencies.killProcessTree(child)
        settle(() => rejectPromise(timeoutError))
      },
      deviceAuth ? CODEX_DEVICE_AUTH_TIMEOUT_MS : LOGIN_TIMEOUT_MS
    )

    const onError = (error: Error): void => {
      settle(() => {
        const isEnoent = (error as NodeJS.ErrnoException).code === 'ENOENT'
        // Why: ENOENT is ambiguous — missing codex binary or missing node in PATH; a resolved full path implies node is missing.
        const isBareCommand = spawnConfig.codexCommand === 'codex'
        const message = isEnoent
          ? isBareCommand
            ? 'Codex CLI not found.'
            : 'Codex CLI found but could not run — Node.js may not be in your PATH.'
          : error.message
        rejectPromise(new Error(message))
      })
    }

    const onClose = (code: number | null): void => {
      settle(() => {
        if (code === 0) {
          resolvePromise()
          return
        }
        const trimmedOutput = output.trim()
        rejectPromise(
          new Error(
            trimmedOutput
              ? `Codex login failed: ${trimmedOutput}`
              : `Codex login exited with code ${code ?? 'unknown'}.`
          )
        )
      })
    }

    child.stdout?.on('data', appendOutput)
    child.stdout?.on('data', publishAuthUrl)
    child.stderr?.on('data', appendOutput)
    child.on('error', onError)
    child.on('close', onClose)
  })
}

function createHostLoginSpawn(
  managedHomePath: string,
  deviceAuth: boolean
): {
  command: string
  args: string[]
  env: NodeJS.ProcessEnv
  codexCommand: string
} {
  const codexCommand = resolveCodexCommand()
  return {
    command: codexCommand,
    args: deviceAuth ? ['login', '--device-auth'] : ['login'],
    env: withCliRuntimeOnPath(codexCommand, { ...process.env, CODEX_HOME: managedHomePath }),
    codexCommand
  }
}
