import { describe, expect, it } from 'vitest'
import { computerProviderUnavailableMessage } from './computer-provider-unavailable-message'

describe('computerProviderUnavailableMessage', () => {
  it('gives macOS developers the helper build and restart step', () => {
    expect(computerProviderUnavailableMessage('darwin')).toContain(
      'run pnpm build:computer-macos and restart Quirky from this worktree'
    )
    expect(computerProviderUnavailableMessage('darwin')).toContain(
      'Quirky Computer Use.app was not found or this macOS version is unsupported'
    )
  })

  it.each(['linux', 'win32', 'freebsd'] as const)('keeps %s absence explicit', (platform) => {
    expect(computerProviderUnavailableMessage(platform)).toBe(
      `computer-use has no native provider for ${platform}`
    )
  })
})
