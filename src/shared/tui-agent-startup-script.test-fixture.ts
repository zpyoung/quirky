import { expect } from 'vitest'
import { tokenizeStartupCommand } from './tui-agent-startup-shell'

// A startup plan's launch command carries the real script as octal escapes fed to `printf %b`.
// Assertions want the script, so this decodes it back.

export function unwrapPosixShellScript(command: string | undefined): string {
  const tokenized = tokenizeStartupCommand(command ?? '')
  expect(tokenized.ok).toBe(true)
  const wrapper = tokenized.ok ? (tokenized.tokens[2] ?? '') : ''
  const encoded = wrapper.match(/printf %b "([\\0-7]+)"/)?.[1]
  if (!encoded) {
    return wrapper
  }
  const bytes = [...encoded.matchAll(/\\0([0-7]{3})/g)].map((match) => Number.parseInt(match[1], 8))
  return new TextDecoder().decode(new Uint8Array(bytes))
}
