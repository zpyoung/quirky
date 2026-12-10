import { describe, expect, it } from 'vitest'
import { resolveSourceControlTerminalArgs } from './source-control-terminal-args'
import { tokenizeStartupCommand } from './tui-agent-startup-shell'

function argv(value: string | null | undefined): string[] {
  const parsed = tokenizeStartupCommand(value ?? '', 'posix')
  if (!parsed.ok) {
    throw new Error(parsed.error)
  }
  return parsed.tokens
}

describe('Source Control terminal choices', () => {
  it.each([true, false])(
    'does not inherit bypass when Ask is saved (model options supported: %s)',
    (supported) => {
      const args = argv(
        resolveSourceControlTerminalArgs(
          'claude',
          undefined,
          { optionValues: { permissionMode: 'ask' } },
          { agentDefaultArgs: { claude: '--verbose --dangerously-skip-permissions' } },
          supported
        )
      )
      expect(args).toContain('--verbose')
      expect(args).not.toContain('--dangerously-skip-permissions')
      expect(args[args.indexOf('--permission-mode') + 1]).toBe('default')
    }
  )

  it('replaces a conflicting inherited model flag without changing unrelated arguments', () => {
    expect(
      argv(
        resolveSourceControlTerminalArgs(
          'claude',
          undefined,
          { model: 'sonnet' },
          {
            agentDefaultArgs: { claude: '--model opus --append-system-prompt "use short replies"' }
          },
          true
        )
      )
    ).toEqual(['--model', 'sonnet', '--append-system-prompt', 'use short replies'])
  })
  it('keeps old hosts on their legacy model configuration and preserves deliberate raw flags', () => {
    const raw = '--model "legacy/model" --verbose'
    const pick = { model: 'sonnet', optionValues: { effort: 'high' } }
    expect(resolveSourceControlTerminalArgs('claude', raw, pick, null, false)).toBe(raw)
    expect(resolveSourceControlTerminalArgs('claude', raw, pick, null, true)).toBe(raw)
    expect(argv(resolveSourceControlTerminalArgs('claude', '--verbose', pick, null, true))).toEqual(
      ['--model', 'sonnet', '--effort', 'high', '--verbose']
    )
  })
})
