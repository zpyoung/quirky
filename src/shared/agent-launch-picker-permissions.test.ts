import { describe, expect, it } from 'vitest'
import {
  canPlanInTerminal,
  effectiveTerminalPermission,
  terminalLaunchPermissionMode
} from './agent-launch-picker-permissions'

describe('effectiveTerminalPermission', () => {
  it.each([
    [undefined, 'full-access'],
    ['', 'ask'],
    ['--model opus --dangerously-skip-permissions', 'full-access'],
    ['--permission-mode bypassPermissions', 'full-access'],
    ['--permission-mode=bypassPermissions --permission-mode plan', 'full-access'],
    ['--permission-mode plan', 'plan'],
    ['--permission-mode plan --permission-mode acceptEdits', 'accept-edits'],
    ['--permission-mode auto --model opus', 'auto'],
    ['--model opus', 'own-settings'],
    ['--permission-mode somethingNew', 'own-settings'],
    ['--append-system-prompt "unclosed', 'own-settings']
  ])('reads Claude arguments %j as %s', (args, expected) => {
    const agentDefaultArgs = args === undefined ? {} : { claude: args }
    expect(effectiveTerminalPermission('claude', { agentDefaultArgs })).toBe(expected)
  })

  it('never reports less than a command override allows', () => {
    const read = (claude: string) =>
      effectiveTerminalPermission('claude', {
        agentDefaultArgs: { claude: '' },
        agentCmdOverrides: { claude }
      })
    expect(read('claude --dangerously-skip-permissions')).toBe('full-access')
    expect(read('claude --permission-mode bypassPermissions')).toBe('full-access')
    expect(read('my-claude-wrapper')).toBe('own-settings')
    expect(read('  ')).toBe('ask')
  })

  it('reads the environment of an agent that takes its mode there', () => {
    const read = (goose: Record<string, string>) =>
      effectiveTerminalPermission('goose', { agentDefaultEnv: { goose } })
    expect(effectiveTerminalPermission('goose', {})).toBe('full-access')
    expect(read({ GOOSE_MODE: 'auto', GOOSE_MODEL: 'x' })).toBe('full-access')
    expect(read({})).toBe('ask')
    expect(read({ GOOSE_MODE: 'smart_approve' })).toBe('own-settings')
  })

  it('covers terminal-only agents, and admits what it cannot tell', () => {
    expect(effectiveTerminalPermission('aider', {})).toBe('full-access')
    expect(effectiveTerminalPermission('aider', { agentDefaultArgs: { aider: '' } })).toBe('ask')
    expect(
      effectiveTerminalPermission('codex', { agentDefaultArgs: { codex: '--approve-for-me' } })
    ).toBe('auto')
    expect(effectiveTerminalPermission('opencode', {})).toBe('own-settings')
  })
})

describe('canPlanInTerminal', () => {
  it('offers Plan to Claude unless its own command would bypass it', () => {
    expect(canPlanInTerminal('claude', {})).toBe(true)
    expect(canPlanInTerminal('claude', { agentCmdOverrides: { claude: 'my-claude' } })).toBe(true)
    for (const claude of [
      'claude --dangerously-skip-permissions',
      'claude --permission-mode bypassPermissions'
    ]) {
      expect(canPlanInTerminal('claude', { agentCmdOverrides: { claude } })).toBe(false)
    }
    expect(canPlanInTerminal('claude', { agentDefaultArgs: { claude: '"unclosed' } })).toBe(false)
    expect(canPlanInTerminal('codex', {})).toBe(false)
  })
})

describe('terminalLaunchPermissionMode', () => {
  it('shows a bypass written as a mode as full access', () => {
    expect(terminalLaunchPermissionMode('claude', '--permission-mode bypassPermissions')).toBe(
      'full-access'
    )
    expect(terminalLaunchPermissionMode('claude', '--model opus')).toBe('ask')
  })
})
