import { stripAnsiEscapeSequences } from '../../shared/ansi-escape-sequences'
import {
  isHostAccountSignInPage,
  type HostAccountSignInChannel
} from '../../shared/host-account-sign-in'
import { isClaudeLocalSignInLink, prepareClaudeSignInBrowser } from './claude-sign-in-browser'
import type { ClaudeCommandConfig, runClaudeCommandProcess } from './claude-command-process'

export async function runClaudePastedCodeLogin(
  folder: ClaudeCommandConfig,
  runCommand: typeof runClaudeCommandProcess,
  channel: HostAccountSignInChannel
): Promise<void> {
  channel.signal.throwIfAborted()
  const browser = await prepareClaudeSignInBrowser(folder)
  try {
    channel.signal.throwIfAborted()
    let output = ''
    let prompted = false
    await runCommand(['auth', 'login', '--claudeai'], folder, 600_000, {
      signal: channel.signal,
      browser: browser.path,
      keepStdinOpen: true,
      onStdout: (chunk, sendCode) => {
        if (prompted) {
          return
        }
        output = `${output}${chunk}`.slice(-8_000)
        for (const [, url] of stripAnsiEscapeSequences(output).matchAll(/(https:\/\/\S+)\s/g)) {
          if (!isHostAccountSignInPage('claude', url) || isClaudeLocalSignInLink(url)) {
            continue
          }
          prompted = true
          channel.onPrompt({ provider: 'claude', url })
          void channel.nextCode.then(
            (code) => {
              if (!channel.signal.aborted) {
                sendCode(`${code}\n`)
              }
            },
            () => {}
          )
          return
        }
      }
    })
  } finally {
    await browser.dispose().catch(() => {
      console.warn('[claude-accounts] Could not remove the temporary sign-in launcher.')
    })
  }
}
