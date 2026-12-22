import { describe, expect, it } from 'vitest'
import { extractLeadingEnvAssignments } from './command-environment'
import { planAgentBinary, planCommitMessageGeneration } from './commit-message-plan'
import { planCustomCommand } from './commit-message-prompt'

describe('command environment assignments', () => {
  it('parses only leading valid names and retains literal values', () => {
    expect(extractLeadingEnvAssignments(['A=x=y', '_EMPTY=', 'agent', 'B=later'])).toEqual({
      env: { A: 'x=y', _EMPTY: '' },
      rest: ['agent', 'B=later']
    })
    for (const name of ['1BAD=x', 'BAD-NAME=x', '=empty']) {
      expect(extractLeadingEnvAssignments([name, 'agent'])).toEqual({ rest: [name, 'agent'] })
    }
  })

  it('uses the real binary for presets and custom commands without expanding expressions', () => {
    expect(planAgentBinary('claude', 'FLAG=1 npx claude')).toEqual({
      ok: true,
      binary: 'npx',
      prefixArgs: ['claude'],
      env: { FLAG: '1' }
    })
    expect(
      planCustomCommand('VALUE="a b=$HOME;$(echo unsafe)" agent KEY=arg {prompt}', 'hello')
    ).toEqual({
      ok: true,
      binary: 'agent',
      args: ['KEY=arg', 'hello'],
      stdinPayload: null,
      env: { VALUE: 'a b=$HOME;$(echo unsafe)' }
    })
    expect(
      planCommitMessageGeneration(
        { agentId: 'claude', model: 'sonnet', agentCommandOverride: 'FLAG=1 claude' },
        'hello'
      )
    ).toMatchObject({ ok: true, plan: { binary: 'claude', env: { FLAG: '1' } } })
  })

  it('rejects assignment-only commands and preserves no-prefix plans', () => {
    expect(planAgentBinary('claude', 'ONLY=env')).toMatchObject({ ok: false })
    expect(planCustomCommand('ONLY=env', 'prompt')).toMatchObject({ ok: false })
    expect(planCustomCommand('agent', 'prompt')).toEqual({
      ok: true,
      binary: 'agent',
      args: [],
      stdinPayload: 'prompt'
    })
  })
})
