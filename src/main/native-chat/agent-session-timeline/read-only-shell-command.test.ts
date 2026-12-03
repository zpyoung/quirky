import { describe, expect, it } from 'vitest'
import { isReadOnlyShellCommand } from './read-only-shell-command'

describe('isReadOnlyShellCommand', () => {
  it.each([
    'git status',
    'git -C ../repo --no-pager log --oneline -5',
    "cd src && rg -n 'a|b > c' | head -20",
    "sed -n '1,200p' src/app.ts",
    'find . -name "*.ts" 2>/dev/null | wc -l',
    'LC_ALL=C grep -r foo .'
  ])('reads only: %s', (command) => {
    expect(isReadOnlyShellCommand(command)).toBe(true)
  })

  it.each([
    'pnpm format',
    'git commit -am wip',
    'git diff --output=patch.diff',
    'cat a > b',
    'echo $(touch x)',
    "sed -i '' s/a/b/ file",
    'find . -name "*.tmp" -delete',
    'ls && rm -rf build'
  ])('may write: %s', (command) => {
    expect(isReadOnlyShellCommand(command)).toBe(false)
  })
})
