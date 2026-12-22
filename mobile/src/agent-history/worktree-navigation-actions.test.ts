import { describe, expect, it, vi } from 'vitest'

// The 1.14.0 barrel re-exports a `LucideProvider` its own context.mjs does not have; Metro and the
// web builder each paper over it, and nothing under test here renders an icon.
vi.mock('lucide-react-native', () => ({ GitBranch: vi.fn() }))
vi.mock('react-native-svg', () => ({ default: vi.fn(), Path: vi.fn() }))

import { MOBILE_AI_VAULT_CAPABILITY } from './agent-history-capability'
import { buildWorktreeNavigationActions } from './worktree-navigation-actions'

function actionsFor(
  navigate: (target: string) => void,
  { hostId = 'host-a', worktreeId = 'wt-1', hostCapabilities = [MOBILE_AI_VAULT_CAPABILITY] } = {}
) {
  return buildWorktreeNavigationActions({
    hostId,
    worktreeId,
    worktreeName: 'my worktree',
    hostCapabilities,
    navigate,
    onDone: () => {}
  })
}

/** Every target these actions build, in the order they offer them. */
function targetsFor(hostId: string, worktreeId?: string): string[] {
  const targets: string[] = []
  for (const action of actionsFor((target) => targets.push(target), { hostId, worktreeId })) {
    action.onPress()
  }
  return targets
}

describe('the worktree row action sheet', () => {
  it('offers both screens on a host that advertises the vault', () => {
    expect(targetsFor('host-a')).toEqual([
      '/h/host-a/source-control/wt-1?name=my+worktree&origin=host',
      '/h/host-a/agent-history/wt-1?name=my+worktree'
    ])
  })

  it('offers only source control on a host that does not', () => {
    const actions = actionsFor(() => {}, { hostCapabilities: [] })
    expect(actions.map((action) => action.label)).toEqual(['Source Control'])
  })

  // A deep link chooses the host id, so `?`, `#` or whitespace must not split the route segment.
  it('encodes a host id that would otherwise stop being one segment', () => {
    expect(targetsFor('host a?b#c')).toEqual([
      '/h/host%20a%3Fb%23c/source-control/wt-1?name=my+worktree&origin=host',
      '/h/host%20a%3Fb%23c/agent-history/wt-1?name=my+worktree'
    ])
  })

  it('encodes the worktree id the same way, which it already did', () => {
    expect(targetsFor('host-a', 'wt/1')).toEqual([
      '/h/host-a/source-control/wt%2F1?name=my+worktree&origin=host',
      '/h/host-a/agent-history/wt%2F1?name=my+worktree'
    ])
  })
})
