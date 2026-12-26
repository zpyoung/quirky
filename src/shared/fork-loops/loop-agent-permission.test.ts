import { describe, expect, it } from 'vitest'
import { applyAgentLaunchPermissionArgs } from '../agent-launch-picker-permissions'
import type { TuiAgent } from '../tui-agent'
import { getTuiAgentDefaultArgs } from '../tui-agent-launch-defaults'
import {
  launchedPermission,
  memberLaunchOverrides,
  permissionProblem
} from './loop-agent-permission'

type Side = [agent: TuiAgent, permission: string | null, chosen?: string]

describe('permissionProblem', () => {
  it.each<[Side, Side, ReturnType<typeof permissionProblem>]>([
    // nothing has more than full access
    [['claude', 'full-access'], ['codex', 'full-access'], null],
    [['claude', 'full-access'], ['aider', null], null],
    [['aider', 'full-access'], ['codex', 'full-access'], null],
    // one family compares in the order of its modes
    [['claude', 'accept-edits'], ['claude', 'ask'], null],
    [['claude', 'accept-edits'], ['claude-agent-teams', 'accept-edits'], null],
    [['claude', 'ask'], ['claude-agent-teams', 'accept-edits'], 'more-permissions'],
    [['claude', 'plan'], ['claude', 'ask'], 'more-permissions'],
    [['codex', 'ask'], ['codex', 'auto'], 'more-permissions'],
    // the same name is not the same right in another family
    [['claude', 'plan'], ['codex', 'ask', 'ask'], 'more-permissions'],
    [['claude', 'ask'], ['codex', 'ask'], 'permissions-unknown'],
    [['claude', 'ask'], ['codex', 'ask', 'ask'], null],
    [['claude', 'auto'], ['codex', 'full-access', 'full-access'], 'more-permissions'],
    [['codex', 'ask'], ['claude', 'full-access'], 'more-permissions'],
    // agents without named modes
    [['opencode', null], ['opencode', null], null],
    [['aider', null], ['aider', 'full-access'], 'more-permissions'],
    [['opencode', null], ['goose', null], 'permissions-unknown'],
    [['opencode', null], ['claude', 'plan', 'plan'], 'permissions-unknown'],
    [['claude', 'auto'], ['goose', null], 'permissions-unknown'],
    [['claude', 'auto'], ['aider', 'full-access'], 'more-permissions'],
    // a mode the agent doesn't have can't be applied, whatever the person started with
    [['claude', 'full-access'], ['codex', 'ask', 'accept-edits'], 'permissions-unknown']
  ])('compares %j with %j', (main, member, expected) => {
    expect(
      permissionProblem(
        { agent: main[0], permission: main[1] },
        { agent: member[0], permission: member[1], chosen: member[2] }
      )
    ).toBe(expected)
  })
})

describe('launchedPermission', () => {
  const asks = applyAgentLaunchPermissionArgs('claude', 'ask', '')
  const defaults = getTuiAgentDefaultArgs('claude')

  it('takes the side that keeps a member from gaining access when the launches differ', () => {
    for (const launches of [
      { attached: defaults, detached: asks },
      { attached: asks, detached: defaults }
    ]) {
      expect(launchedPermission('claude', launches, 'lower')).toBe('ask')
      expect(launchedPermission('claude', launches, 'higher')).toBe('full-access')
    }
  })

  it('does not read a missing name as "ask"', () => {
    const launches = { attached: '', detached: '' }
    expect(launchedPermission('aider', launches, 'higher')).toBeNull()
    expect(launchedPermission('codex', launches, 'higher')).toBe('ask')
  })
})

describe('memberLaunchOverrides', () => {
  it('spells out the mode, or the agent would start with its full-access default', () => {
    const member = { agent: 'codex', model: 'gpt-5', effort: 'high' } as const
    expect(memberLaunchOverrides(member, 'ask')).toEqual({
      model: 'gpt-5',
      optionValues: { effort: 'high', permissionMode: 'ask' }
    })
  })

  it('sends no mode to an agent whose launch would refuse one', () => {
    expect(memberLaunchOverrides({ agent: 'aider' }, 'full-access')).toEqual({})
  })
})
