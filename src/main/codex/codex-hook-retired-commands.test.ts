import { describe, expect, it } from 'vitest'
import { isRetiredCodexHookCommand } from './codex-hook-retired-commands'

describe('isRetiredCodexHookCommand', () => {
  it.each([
    ['the #1019 double-quoted form', '/bin/sh "/u/Library/quirky/agent-hooks/codex-hook.sh"'],
    [
      'the #1536 exec-guarded form',
      "if [ -x '/u/.quirky/agent-hooks/codex-hook.sh' ]; then /bin/sh '/u/.quirky/agent-hooks/codex-hook.sh'; fi"
    ],
    [
      'an exec-guarded form with a quoted apostrophe',
      "if [ -x '/u/o'\\''k/agent-hooks/codex-hook.sh' ]; then /bin/sh '/u/o'\\''k/agent-hooks/codex-hook.sh'; fi"
    ],
    [
      "the real-home lane's first file-guarded form",
      "if [ -f '/u/.quirky/agent-hooks/codex-hook.sh' ] && [ -r '/u/.quirky/agent-hooks/codex-hook.sh' ] && [ -x '/u/.quirky/agent-hooks/codex-hook.sh' ]; then /bin/sh '/u/.quirky/agent-hooks/codex-hook.sh'; else cat >/dev/null 2>&1 || :; fi"
    ]
  ])('matches %s', (_case, command) => {
    expect(isRetiredCodexHookCommand(command)).toBe(true)
  })
})
