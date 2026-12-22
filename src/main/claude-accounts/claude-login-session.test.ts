import { existsSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CLAUDE_SIGN_IN_FAILED_MESSAGE } from '../../shared/claude-sign-in-link'
import type { ClaudeCommandConfig, ClaudeCommandOptions } from './claude-command-process'
import { runClaudeLoginSession } from './claude-login-session'

const LINK =
  'https://claude.com/cai/oauth/authorize?code=true&redirect_uri=http%3A%2F%2Flocalhost%3A5000%2Fcallback&state=s'
const roots: string[] = []
type RunCommand = (
  args: string[],
  config: ClaudeCommandConfig,
  timeoutMs: number,
  options?: ClaudeCommandOptions
) => Promise<string>
afterEach(() => roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true })))

function folder(): ClaudeCommandConfig {
  const configDir = mkdtempSync(join(tmpdir(), 'claude-login-session-'))
  roots.push(configDir)
  return { configDir }
}

// Why rename: the stand-in hands its link over whole; a direct write lets the poller read it empty.
function handOverClaudeSignInLink(configDir: string, link: string): void {
  const helperPath = join(configDir, '.quirky-sign-in-browser')
  writeFileSync(`${helperPath}.tmp`, link)
  renameSync(`${helperPath}.tmp`, `${helperPath}.link`)
}

describe('runClaudeLoginSession', () => {
  it('leaves a login without a link handler to open its own browser', async () => {
    const config = folder()
    const runCommand = vi.fn<RunCommand>(async (_args, _config, _ms, options) => {
      expect(options?.browser).toBeUndefined()
      expect(existsSync(join(config.configDir, '.quirky-sign-in-browser'))).toBe(false)
      return ''
    })
    await runClaudeLoginSession(config, { runCommand, setCancel: vi.fn() })
    expect(runCommand).toHaveBeenCalledTimes(1)
  })

  it('never hands over a link that is not a Claude sign-in, and ends the login', async () => {
    const config = folder()
    const onLink = vi.fn()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const runCommand = vi.fn<RunCommand>(async (_args, _config, _ms, options) => {
      handOverClaudeSignInLink(config.configDir, 'http://claude.com/oauth')
      await vi.waitFor(() => expect(options?.signal?.aborted).toBe(true))
      throw new Error('Claude sign-in was cancelled.')
    })
    await expect(
      runClaudeLoginSession(config, { runCommand, setCancel: vi.fn() }, onLink)
    ).rejects.toThrow(CLAUDE_SIGN_IN_FAILED_MESSAGE)
    expect(onLink).not.toHaveBeenCalled()
    warn.mockRestore()
  })

  it('never hands over a link for a login the user already cancelled', async () => {
    const config = folder()
    const onLink = vi.fn()
    let cancel: (() => boolean) | null = null
    const runCommand = vi.fn<RunCommand>(async (_args, _config, _ms, options) => {
      // Claude writes its link as the cancel lands.
      handOverClaudeSignInLink(config.configDir, LINK)
      expect(cancel?.()).toBe(true)
      expect(options?.signal?.aborted).toBe(true)
      // Give the link watcher its chance to read the file.
      await new Promise((resolve) => setTimeout(resolve, 300))
      throw new Error('Claude sign-in was cancelled.')
    })
    await expect(
      runClaudeLoginSession(
        config,
        {
          runCommand,
          setCancel: (next) => {
            cancel ??= next
          }
        },
        onLink
      )
    ).rejects.toThrow('cancelled')
    expect(onLink).not.toHaveBeenCalled()
  })
})
