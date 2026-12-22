import { describe, expect, it, vi } from 'vitest'
import { buildObservedSetupCommand, createSetupCompletionScanner } from './setup-completion-signal'

describe('orchestration setup completion signal', () => {
  it('preserves a POSIX setup exit code in a visible completion signal', () => {
    const { command } = buildObservedSetupCommand(
      '/repo/.git/quirky/setup-runner.sh',
      'token-posix'
    )

    expect(command).toContain('bash /repo/.git/quirky/setup-runner.sh')
    expect(command).toContain('__QUIRKY_SETUP_COMPLETE__:token-posix:%s\\n')
    expect(command).toContain('"$status"')
    expect(command).toContain('exit "$status"')
    // Pair-inserting line editors (zsh-autopair) corrupt typed brackets (#18059).
    expect(command).not.toMatch(/[()[\]{}]/)
  })

  it('recognizes one completion signal across output chunk boundaries', () => {
    const onComplete = vi.fn()
    const scanner = createSetupCompletionScanner('token-chunks', onComplete)

    scanner.scan('installing...\r\n__QUIRKY_SETUP_COMPLETE__:wrong:0\r\n__QUIRKY_SETUP_COMP')
    scanner.scan('LETE__:token-chunks:1')
    expect(onComplete).not.toHaveBeenCalled()
    scanner.scan('7\r')
    expect(onComplete).not.toHaveBeenCalled()
    scanner.scan('\nPS C:\\repo>')
    scanner.scan('__QUIRKY_SETUP_COMPLETE__:token-chunks:0\r\n')

    expect(onComplete).toHaveBeenCalledOnce()
    expect(onComplete).toHaveBeenCalledWith(17)
  })
})
