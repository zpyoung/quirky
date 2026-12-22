import { spawnProcess } from '@quirky/process-host'
import { withCliRuntimeOnPath } from '../../shared/node-cli-command-resolution'
import { resolveClaudeCommand } from '../codex-cli/command'
import { terminateClaudeProcess } from './claude-login-process-termination'

const MAX_COMMAND_OUTPUT_CHARS = 4_000
const CLAUDE_AUTH_DENIED_PATTERN =
  /\baccess_denied\b|authorization (?:request )?(?:was )?denied|sign-?in (?:was )?denied|login (?:was )?denied/i

export type ClaudeCommandConfig = {
  configDir: string
}

export type ClaudeCommandOptions = {
  signal?: AbortSignal
  keepStdinOpen?: boolean
  /** BROWSER for Claude, as Claude's own host sees the path. */
  browser?: string
  onStdout?: (text: string, writeStdin: (text: string) => void) => void
}

export function runClaudeCommandProcess(
  args: string[],
  config: ClaudeCommandConfig,
  timeoutMs: number,
  options?: ClaudeCommandOptions
): Promise<string> {
  return new Promise((resolvePromise, rejectPromise) => {
    const claudeCommand = resolveClaudeCommand()
    const child = spawnProcess({
      program: claudeCommand,
      args,
      env: withCliRuntimeOnPath(claudeCommand, {
        ...process.env,
        ...claudeConfigDirEnv(config.configDir, options?.browser)
      }),
      // Why: Claude's browser auth can bind its callback lifetime to stdin.
      // Keeping stdin open prevents hidden managed-login runs from tearing down
      // the local callback server before the browser returns.
      stdio: [options?.keepStdinOpen ? 'pipe' : 'ignore', 'pipe', 'pipe'],
      detached: true
    })
    const stdout = child.stdout
    const stderr = child.stderr
    if (!stdout || !stderr) {
      if (options?.keepStdinOpen) {
        child.stdin?.destroy()
      }
      child.kill()
      rejectPromise(new Error('Claude command failed to open output streams.'))
      return
    }
    const completionEvent = 'close'
    let settled = false
    let output = ''
    let timeout: ReturnType<typeof setTimeout> | null = null
    let terminationPending = false

    const stdin = child.stdin
    const writeStdin = (text: string): void => {
      if (!settled && stdin && !stdin.destroyed) {
        stdin.write(text)
      }
    }
    const forwardStdout = (chunk: Buffer): void => {
      options?.onStdout?.(chunk.toString(), writeStdin)
    }
    const onStdinError = (): void => {
      killChild(() =>
        settle(() => rejectPromise(new Error('Claude stopped accepting the sign-in code.')))
      )
    }
    const cleanupListeners = (): void => {
      if (timeout) {
        clearTimeout(timeout)
        timeout = null
      }
      stdout?.off('data', appendOutput)
      stdout?.off('data', forwardStdout)
      stderr?.off('data', appendOutput)
      child.off('error', onError)
      child.off(completionEvent, onDone)
      options?.signal?.removeEventListener('abort', onAbort)
      if (options?.keepStdinOpen) {
        child.stdin?.destroy()
      }
    }
    const settle = (callback: () => void): void => {
      if (settled) {
        return
      }
      settled = true
      cleanupListeners()
      callback()
    }
    const killChild = (afterKill: () => void): void => {
      if (terminationPending || settled) {
        return
      }
      terminationPending = true
      terminateClaudeProcess(child, afterKill)
    }
    const appendOutput = (chunk: Buffer): void => {
      output = `${output}${chunk.toString()}`
      if (output.length > MAX_COMMAND_OUTPUT_CHARS) {
        output = output.slice(-MAX_COMMAND_OUTPUT_CHARS)
      }
      if (CLAUDE_AUTH_DENIED_PATTERN.test(output)) {
        killChild(() =>
          settle(() => rejectPromise(new Error('Claude sign-in was denied. Please try again.')))
        )
      }
    }
    const onAbort = (): void => {
      killChild(() => settle(() => rejectPromise(new Error('Claude sign-in was cancelled.'))))
    }
    const onError = (error: Error): void => {
      if (!terminationPending) {
        settle(() => rejectPromise(error))
      }
    }
    const onDone = (code: number | null): void => {
      if (terminationPending) {
        return
      }
      settle(() => {
        if (code === 0) {
          resolvePromise(output)
          return
        }
        const trimmedOutput = output.trim()
        rejectPromise(
          new Error(
            trimmedOutput
              ? `Claude command failed: ${trimmedOutput}`
              : `Claude command exited with code ${code ?? 'unknown'}.`
          )
        )
      })
    }

    timeout = setTimeout(() => {
      killChild(() =>
        settle(() => rejectPromise(new Error('Claude sign-in took too long to finish.')))
      )
    }, timeoutMs)
    stdout?.on('data', appendOutput)
    if (options?.onStdout) {
      stdout?.on('data', forwardStdout)
      // Keep the error listener through teardown; a pending write can fail after cancellation.
      stdin?.on('error', onStdinError)
    }
    stderr?.on('data', appendOutput)
    child.on('error', onError)
    child.on(completionEvent, onDone)
    if (options?.signal?.aborted) {
      onAbort()
    } else {
      options?.signal?.addEventListener('abort', onAbort, { once: true })
    }
  })
}

// Why only this variable: account terminals set just CLAUDE_CONFIG_DIR, so Claude keys the login the same way.
function claudeConfigDirEnv(configDir: string, browser: string | undefined): NodeJS.ProcessEnv {
  return browser
    ? { CLAUDE_CONFIG_DIR: configDir, BROWSER: browser }
    : { CLAUDE_CONFIG_DIR: configDir }
}
